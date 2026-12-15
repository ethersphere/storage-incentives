// SPDX-License-Identifier: BSD-3-Clause
pragma solidity ^0.8.19;
import "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import "@openzeppelin/contracts/access/AccessControl.sol";
import "@openzeppelin/contracts/security/Pausable.sol";

/**
 * @title PostageStamp contract
 * @author The Swarm Authors
 * @dev The postage stamp contracts allows users to create and manage postage stamp batches.
 * Balance is normalised to be per chunk and the total spend since the contract was deployed, i.e. when a batch
 * is bought, its per-chunk balance is supplemented with the current cost of storing one chunk since the beginning of time,
 * as if the batch had existed since the contract's inception. A batch with a normalised balance less than or equal
 * to _currentTotalOutPayment_ is expired.
 *
 * The _currentTotalOutPayment_ is calculated using _totalOutPayment_ which is updated during _setPrice_ events so
 * that the applicable per-chunk prices can be charged for the relevant periods of time.
 *
 * Expiry uses expiry buckets, not a sorted list of the batches. An expiry bucket is not the stamp bucket of a batch
 * (bucketDepth).
 * - The normalised balance scale is split into expiry buckets of EXPIRY_BUCKET_WIDTH units. The contract rounds the
 *   normalised balance of each batch down to the start of an expiry bucket, and charges the owner only up to there.
 *   So all batches of an expiry bucket expire at the same outpayment, and the contract keeps only the sum of their
 *   chunks.
 * - validChunkCount is the chunks of all live batches. They pay the pot for each unit of outpayment, as before. The
 *   expiry buckets hold no payments.
 * - When the outpayment reaches the start of an expiry bucket, the chunks of that expiry bucket leave
 *   validChunkCount. A bitmap finds the next expiry bucket in use.
 * - A purchase, a top-up or a depth increase changes one or two expiry buckets. Its gas does not depend on the
 *   number of batches.
 * The pot is always exactly what the valid batches paid. A winner gets the part that they paid up to the start of the
 * current round (claimablePot). The payments of the open round stay in the pot for the next winner.
 * Expired batches are not deleted. The views (batches, batchOwner, ...) return zero values for an expired batch.
 *
 * The amount of chunks a batch can stamp is determined by the _bucketDepth_. A batch may store a maximum of 2^depth chunks.
 */

contract PostageStamp is AccessControl, Pausable {
    // ----------------------------- State variables ------------------------------

    // Address of the ERC20 token this contract references.
    address public bzzToken;

    // Minimum allowed depth of bucket.
    uint8 public minimumBucketDepth;

    // Role allowed to increase totalOutPayment.
    bytes32 public immutable PRICE_ORACLE_ROLE;

    // Role allowed to pause
    bytes32 public immutable PAUSER_ROLE;
    // Role allowed to withdraw the pot.
    bytes32 public immutable REDISTRIBUTOR_ROLE;

    // Associate every batch id with batch data. Read it with batches(), which hides expired batches.
    mapping(bytes32 => Batch) internal batchData;

    // Total out payment per chunk, at the blockheight of the last price change.
    uint256 private totalOutPayment;

    // What the batches paid up to lastExpiryBalance and no winner got yet. It includes the open round.
    uint256 public pot;

    // The part of the pot that the next winner gets: the payments up to the start of the current round.
    uint256 public claimablePot;

    // The outpayment up to which the pot is computed.
    uint256 public lastExpiryBalance;

    // Width of an expiry bucket of the normalised balance scale, in units of outpayment per chunk. The normalised
    // balance of a batch is always a multiple of it, so a batch expires exactly at the start of an expiry bucket.
    uint256 public constant EXPIRY_BUCKET_WIDTH = 1 << 21;

    // Maximum batch depth, so that the chunk sums cannot overflow.
    uint8 public constant MAX_DEPTH = 64;

    // Number of blocks in a round of Redistribution.
    uint256 private constant ROUND_LENGTH = 152;

    // Expiry bucket index (normalised balance / EXPIRY_BUCKET_WIDTH) to the chunks of the batches that expire at
    // its start. An expiry bucket holds no payments.
    mapping(uint256 => uint256) public expiryBuckets;

    // Bit b of word w is set when expiry bucket w * 256 + b is in use.
    mapping(uint256 => uint256) internal expiryBucketBitmap;

    // Combined chunk capacity of the live batches at lastExpiryBalance. They pay the pot for each unit of outpayment.
    uint256 public validChunkCount;

    // Price from the last update.
    uint64 public lastPrice;

    // blocks in 24 hours ~ 24 * 60 * 60 / 5 = 17280
    uint64 public minimumValidityBlocks = 17280;

    // Block at which the last update occured.
    uint64 public lastUpdatedBlock;

    // First block of the last round whose start the pot update passed.
    uint64 internal roundStart;

    // ----------------------------- Type declarations ------------------------------

    struct Batch {
        // Owner of this batch (0 if not valid).
        address owner;
        // Current depth of this batch.
        uint8 depth;
        // Bucket depth defined in this batch
        uint8 bucketDepth;
        // Whether this batch is immutable.
        bool immutableFlag;
        // When was this batch last updated. Packed in the first slot with the fields above.
        uint64 lastUpdatedBlockNumber;
        // Normalised balance per chunk. A multiple of EXPIRY_BUCKET_WIDTH.
        uint256 normalisedBalance;
    }

    struct ImportBatch {
        bytes32 batchId;
        address owner;
        uint8 depth;
        uint8 bucketDepth;
        bool immutableFlag;
        uint256 remainingBalance;
    }

    // ----------------------------- Events ------------------------------

    /**
     * @dev Emitted when a new batch is created.
     */
    event BatchCreated(
        bytes32 indexed batchId,
        uint256 totalAmount,
        uint256 normalisedBalance,
        address owner,
        uint8 depth,
        uint8 bucketDepth,
        bool immutableFlag
    );

    /**
     * @dev Emitted when an pot is Withdrawn.
     */
    event PotWithdrawn(address recipient, uint256 totalAmount);

    /**
     * @dev Emitted when an existing batch is topped up.
     */
    event BatchTopUp(bytes32 indexed batchId, uint256 topupAmount, uint256 normalisedBalance);

    /**
     * @dev Emitted when the depth of an existing batch increases.
     */
    event BatchDepthIncrease(bytes32 indexed batchId, uint8 newDepth, uint256 normalisedBalance);

    /**
     *@dev Emitted on every price update.
     */
    event PriceUpdate(uint256 price);

    /**
     *@dev Emitted on every batch failed in bulk batch creation
     */
    event CopyBatchFailed(uint index, bytes32 batchId);

    // ----------------------------- Errors ------------------------------

    error ZeroAddress(); // Owner cannot be the zero address
    error InvalidDepth(); // Invalid bucket depth
    error BatchExists(); // Batch already exists
    error InsufficientBalance(); // Insufficient initial balance for 24h minimum validity
    error TransferFailed(); // Failed transfer of BZZ tokens
    error ZeroBalance(); // The balance does not reach the start of an expiry bucket
    error AdministratorOnly(); // Only administrator can use copy method
    error BatchDoesNotExist(); // Batch does not exist or has expired
    error BatchExpired(); // Batch already expired
    error BatchTooSmall(); // Batch too small to renew
    error TopUpTooSmall(); // Top-up is less than one expiry bucket
    error NotBatchOwner(); // Not batch owner
    error DepthNotIncreasing(); // Depth not increasing
    error PriceOracleOnly(); // Only price oracle can set the price
    error TotalOutpaymentDecreased(); // Current total outpayment should never decrease
    error OnlyPauser(); // Only Pauser role can pause or unpause contracts
    error OnlyRedistributor(); // Only redistributor role can withdraw from the contract

    // ----------------------------- CONSTRUCTOR ------------------------------

    /**
     * @param _bzzToken The ERC20 token address to reference in this contract.
     * @param _minimumBucketDepth The minimum bucket depth of batches that can be purchased.
     */
    constructor(address _bzzToken, uint8 _minimumBucketDepth) {
        bzzToken = _bzzToken;
        minimumBucketDepth = _minimumBucketDepth;
        PRICE_ORACLE_ROLE = keccak256("PRICE_ORACLE_ROLE");
        PAUSER_ROLE = keccak256("PAUSER_ROLE");
        REDISTRIBUTOR_ROLE = keccak256("REDISTRIBUTOR_ROLE");
        _setupRole(DEFAULT_ADMIN_ROLE, msg.sender);
        _setupRole(PAUSER_ROLE, msg.sender);
    }

    ////////////////////////////////////////
    //            STATE CHANGING          //
    ////////////////////////////////////////

    /**
     * @notice Create a new batch.
     * @dev At least `_initialBalancePerChunk*2^depth` tokens must be approved in the ERC20 token contract.
     * The batch expires at the start of an expiry bucket, so the contract charges up to one expiry bucket per chunk
     * less.
     * @param _owner Owner of the new batch.
     * @param _initialBalancePerChunk Initial balance per chunk.
     * @param _depth Initial depth of the new batch.
     * @param _nonce A random value used in the batch id derivation to allow multiple batches per owner.
     * @param _immutable Whether the batch is mutable.
     */
    function createBatch(
        address _owner,
        uint256 _initialBalancePerChunk,
        uint8 _depth,
        uint8 _bucketDepth,
        bytes32 _nonce,
        bool _immutable
    ) external whenNotPaused returns (bytes32) {
        if (_owner == address(0)) {
            revert ZeroAddress();
        }

        if (_bucketDepth == 0 || _bucketDepth < minimumBucketDepth || _bucketDepth >= _depth) {
            revert InvalidDepth();
        }

        bytes32 batchId = keccak256(abi.encode(msg.sender, _nonce));
        if (_isAlive(batchData[batchId])) {
            revert BatchExists();
        }

        if (_initialBalancePerChunk < minimumInitialBalancePerChunk()) {
            revert InsufficientBalance();
        }

        uint256 normalisedBalance = _expiryBucketStart(_initialBalancePerChunk);
        uint256 totalAmount = (normalisedBalance - currentTotalOutPayment()) * (1 << _depth);
        if (!ERC20(bzzToken).transferFrom(msg.sender, address(this), totalAmount)) {
            revert TransferFailed();
        }

        _storeBatch(batchId, _owner, _depth, _bucketDepth, _immutable, normalisedBalance, totalAmount);

        return batchId;
    }

    /**
     * @notice Manually create a new batch when facilitating migration, can only be called by the Admin role.
     * @dev At least `_initialBalancePerChunk*2^depth` tokens must be approved in the ERC20 token contract.
     * @param _owner Owner of the new batch.
     * @param _initialBalancePerChunk Initial balance per chunk of the batch.
     * @param _depth Initial depth of the new batch.
     * @param _batchId BatchId being copied (from previous version contract data).
     * @param _immutable Whether the batch is mutable.
     */
    function copyBatch(
        address _owner,
        uint256 _initialBalancePerChunk,
        uint8 _depth,
        uint8 _bucketDepth,
        bytes32 _batchId,
        bool _immutable
    ) public whenNotPaused {
        if (!hasRole(DEFAULT_ADMIN_ROLE, msg.sender)) {
            revert AdministratorOnly();
        }

        if (_owner == address(0)) {
            revert ZeroAddress();
        }

        if (_bucketDepth == 0 || _bucketDepth >= _depth) {
            revert InvalidDepth();
        }

        if (_isAlive(batchData[_batchId])) {
            revert BatchExists();
        }

        uint256 normalisedBalance = _expiryBucketStart(_initialBalancePerChunk);
        uint256 totalAmount = (normalisedBalance - currentTotalOutPayment()) * (1 << _depth);
        _storeBatch(_batchId, _owner, _depth, _bucketDepth, _immutable, normalisedBalance, totalAmount);
    }

    /**
     * @notice Import batches in bulk
     * @dev Import batches in bulk to lower the number of transactions needed,
     * @dev becase of block limitations 90 batches per trx is ceiling, 60 to 70 sweetspot
     * @param bulkBatches array of batches
     */
    function copyBatchBulk(ImportBatch[] calldata bulkBatches) external {
        if (!hasRole(DEFAULT_ADMIN_ROLE, msg.sender)) {
            revert AdministratorOnly();
        }
        for (uint i = 0; i < bulkBatches.length; i++) {
            ImportBatch memory _batch = bulkBatches[i];
            try
                this.copyBatch(
                    _batch.owner,
                    _batch.remainingBalance,
                    _batch.depth,
                    _batch.bucketDepth,
                    _batch.batchId,
                    _batch.immutableFlag
                )
            {
                // Successful copyBatch call
            } catch {
                // copyBatch failed, handle error
                emit CopyBatchFailed(i, _batch.batchId);
            }
        }
    }

    /**
     * @notice Top up an existing batch.
     * @dev At least `_topupAmountPerChunk*2^depth` tokens must be approved in the ERC20 token contract.
     * The contract charges only for whole expiry buckets, and rejects a top-up of less than one expiry bucket.
     * @param _batchId The id of an existing batch.
     * @param _topupAmountPerChunk The amount of additional tokens to add per chunk.
     */
    function topUp(bytes32 _batchId, uint256 _topupAmountPerChunk) external whenNotPaused {
        Batch memory batch = batchData[_batchId];

        if (batch.owner == address(0)) {
            revert BatchDoesNotExist();
        }

        if (batch.normalisedBalance <= currentTotalOutPayment()) {
            revert BatchExpired();
        }

        if (batch.depth <= minimumBucketDepth) {
            revert BatchTooSmall();
        }

        if (remainingBalance(_batchId) + (_topupAmountPerChunk) < minimumInitialBalancePerChunk()) {
            revert InsufficientBalance();
        }

        // The batch must expire at the start of an expiry bucket: the sender pays only for whole expiry buckets.
        _topupAmountPerChunk -= _topupAmountPerChunk % EXPIRY_BUCKET_WIDTH;
        if (_topupAmountPerChunk == 0) {
            revert TopUpTooSmall();
        }

        // per chunk balance multiplied by the batch size in chunks must be transferred from the sender
        uint256 totalAmount = _topupAmountPerChunk * (1 << batch.depth);
        if (!ERC20(bzzToken).transferFrom(msg.sender, address(this), totalAmount)) {
            revert TransferFailed();
        }

        _account(type(uint256).max);
        uint256 size = uint256(1) << batch.depth;
        _remove(size, batch.normalisedBalance);
        batch.normalisedBalance = batch.normalisedBalance + (_topupAmountPerChunk);
        _add(size, batch.normalisedBalance);

        batchData[_batchId].normalisedBalance = batch.normalisedBalance;
        emit BatchTopUp(_batchId, totalAmount, batch.normalisedBalance);
    }

    /**
     * @notice Increase the depth of an existing batch.
     * @dev Can only be called by the owner of the batch. The new normalised balance is rounded down to the start of
     * an expiry bucket. The rest, less than one expiry bucket per chunk, stays in the contract and does not enter
     * the pot.
     * @param _batchId the id of an existing batch.
     * @param _newDepth the new (larger than the previous one) depth for this batch.
     */
    function increaseDepth(bytes32 _batchId, uint8 _newDepth) external whenNotPaused {
        Batch memory batch = batchData[_batchId];

        if (batch.owner != msg.sender) {
            revert NotBatchOwner();
        }

        if (!(minimumBucketDepth < _newDepth && batch.depth < _newDepth)) {
            revert DepthNotIncreasing();
        }

        if (_newDepth > MAX_DEPTH) {
            revert InvalidDepth();
        }

        if (batch.normalisedBalance <= currentTotalOutPayment()) {
            revert BatchExpired();
        }

        uint8 depthChange = _newDepth - batch.depth;
        uint256 newRemainingBalance = remainingBalance(_batchId) / (1 << depthChange);

        if (newRemainingBalance < minimumInitialBalancePerChunk()) {
            revert InsufficientBalance();
        }

        _account(type(uint256).max);
        _remove(uint256(1) << batch.depth, batch.normalisedBalance);
        batch.normalisedBalance = _expiryBucketStart(newRemainingBalance);
        _add(uint256(1) << _newDepth, batch.normalisedBalance);

        batchData[_batchId].depth = _newDepth;
        batchData[_batchId].lastUpdatedBlockNumber = uint64(block.number);
        batchData[_batchId].normalisedBalance = batch.normalisedBalance;

        emit BatchDepthIncrease(_batchId, _newDepth, batch.normalisedBalance);
    }

    /**
     * @notice Set a new price.
     * @dev Can only be called by the price oracle role.
     * @param _price The new price.
     */
    function setPrice(uint256 _price) external {
        if (!hasRole(PRICE_ORACLE_ROLE, msg.sender)) {
            revert PriceOracleOnly();
        }

        // The old price is valid up to the start of the round, so close the round before the price changes.
        _closeRound(type(uint256).max);

        if (lastPrice != 0) {
            totalOutPayment = currentTotalOutPayment();
        }

        lastPrice = uint64(_price);
        lastUpdatedBlock = uint64(block.number);

        emit PriceUpdate(_price);
    }

    function setMinimumValidityBlocks(uint64 _value) external {
        if (!hasRole(DEFAULT_ADMIN_ROLE, msg.sender)) {
            revert AdministratorOnly();
        }

        minimumValidityBlocks = _value;
    }

    /**
     * @notice Bring the pot up to date for a limited number of expiry buckets.
     * @dev Can be used if bringing the pot up to date in one call would exceed the block gas limit.
     * Each expiry bucket in use whose start the outpayment passed counts as one.
     * @param limit The maximum number of expiry buckets to close.
     */
    function expireLimited(uint256 limit) public {
        _account(limit);
    }

    /**
     * @notice The amount that the next winner gets: what the batches paid up to the start of the current round,
     * and no winner got yet.
     */
    function totalPot() public returns (uint256) {
        _account(type(uint256).max);
        uint256 balance = ERC20(bzzToken).balanceOf(address(this));
        return claimablePot < balance ? claimablePot : balance;
    }

    /**
     * @notice Withdraw the claimable pot, authorised callers only.
     * @param beneficiary Recieves the claimable pot.
     */

    function withdraw(address beneficiary) external {
        if (!hasRole(REDISTRIBUTOR_ROLE, msg.sender)) {
            revert OnlyRedistributor();
        }

        uint256 totalAmount = totalPot();
        if (!ERC20(bzzToken).transfer(beneficiary, totalAmount)) {
            revert TransferFailed();
        }

        emit PotWithdrawn(beneficiary, totalAmount);
        // The payments of the open round stay in the pot.
        pot -= claimablePot;
        claimablePot = 0;
    }

    /**
     * @notice Pause the contract.
     * @dev Can only be called by the pauser when not paused.
     * The contract can be provably stopped by renouncing the pauser role and the admin role once paused.
     */
    function pause() public {
        if (!hasRole(PAUSER_ROLE, msg.sender)) {
            revert OnlyPauser();
        }
        _pause();
    }

    /**
     * @notice Unpause the contract.
     * @dev Can only be called by the pauser role while paused.
     */
    function unPause() public {
        if (!hasRole(PAUSER_ROLE, msg.sender)) {
            revert OnlyPauser();
        }

        _unpause();
    }

    ////////////////////////////////////////
    //            STATE READING           //
    ////////////////////////////////////////

    /**
     * @notice Total per-chunk cost since the contract's deployment.
     * @dev Returns the total normalised all-time per chunk payout.
     * Only Batches with a normalised balance greater than this are valid.
     */
    function currentTotalOutPayment() public view returns (uint256) {
        uint256 blocks = block.number - lastUpdatedBlock;
        uint256 increaseSinceLastUpdate = lastPrice * (blocks);
        return totalOutPayment + (increaseSinceLastUpdate);
    }

    function minimumInitialBalancePerChunk() public view returns (uint256) {
        return minimumValidityBlocks * lastPrice;
    }

    /**
     * @notice Return the per chunk balance not yet used up.
     * @param _batchId The id of an existing batch.
     */
    function remainingBalance(bytes32 _batchId) public view returns (uint256) {
        Batch memory batch = batchData[_batchId];

        if (batch.owner == address(0)) {
            revert BatchDoesNotExist(); // Batch does not exist
        }

        if (batch.normalisedBalance <= currentTotalOutPayment()) {
            return 0;
        }

        return batch.normalisedBalance - currentTotalOutPayment();
    }

    /**
     * @notice Indicates whether batches expired since the last pot update.
     */
    function expiredBatchesExist() public view returns (bool) {
        uint256 end = currentTotalOutPayment() / EXPIRY_BUCKET_WIDTH + 1;
        return _nextExpiryBucket(lastExpiryBalance / EXPIRY_BUCKET_WIDTH + 1, end) < end;
    }

    /**
     * @notice Batch data. All values are zero for a batch that does not exist or is expired.
     */
    function batches(
        bytes32 _batchId
    )
        public
        view
        returns (
            address owner,
            uint8 depth,
            uint8 bucketDepth,
            bool immutableFlag,
            uint256 normalisedBalance,
            uint256 lastUpdatedBlockNumber
        )
    {
        Batch storage batch = batchData[_batchId];
        if (_isAlive(batch)) {
            return (
                batch.owner,
                batch.depth,
                batch.bucketDepth,
                batch.immutableFlag,
                batch.normalisedBalance,
                batch.lastUpdatedBlockNumber
            );
        }
    }

    function batchOwner(bytes32 _batchId) public view returns (address owner) {
        (owner, , , , , ) = batches(_batchId);
    }

    function batchDepth(bytes32 _batchId) public view returns (uint8 depth) {
        (, depth, , , , ) = batches(_batchId);
    }

    function batchBucketDepth(bytes32 _batchId) public view returns (uint8 bucketDepth) {
        (, , bucketDepth, , , ) = batches(_batchId);
    }

    function batchImmutableFlag(bytes32 _batchId) public view returns (bool immutableFlag) {
        (, , , immutableFlag, , ) = batches(_batchId);
    }

    function batchNormalisedBalance(bytes32 _batchId) public view returns (uint256 normalisedBalance) {
        (, , , , normalisedBalance, ) = batches(_batchId);
    }

    function batchLastUpdatedBlockNumber(bytes32 _batchId) public view returns (uint256 lastUpdatedBlockNumber) {
        (, , , , , lastUpdatedBlockNumber) = batches(_batchId);
    }

    ////////////////////////////////////////
    //              INTERNAL              //
    ////////////////////////////////////////

    function _isAlive(Batch storage batch) internal view returns (bool) {
        return batch.owner != address(0) && batch.normalisedBalance > currentTotalOutPayment();
    }

    /**
     * @dev The normalised balance of a batch that gets `_balancePerChunk` now: the start of the last expiry bucket
     * that the balance reaches. So the batch pays the pot only for whole expiry buckets, and nothing of it is late.
     */
    function _expiryBucketStart(uint256 _balancePerChunk) internal view returns (uint256 normalisedBalance) {
        normalisedBalance = currentTotalOutPayment() + _balancePerChunk;
        normalisedBalance -= normalisedBalance % EXPIRY_BUCKET_WIDTH;
        if (normalisedBalance <= currentTotalOutPayment()) {
            revert ZeroBalance();
        }
    }

    function _storeBatch(
        bytes32 _batchId,
        address _owner,
        uint8 _depth,
        uint8 _bucketDepth,
        bool _immutable,
        uint256 _normalisedBalance,
        uint256 _totalAmount
    ) internal {
        if (_depth > MAX_DEPTH) {
            revert InvalidDepth();
        }

        // This also removes the chunks of an expired batch with the same id.
        _account(type(uint256).max);
        _add(uint256(1) << _depth, _normalisedBalance);

        batchData[_batchId] = Batch({
            owner: _owner,
            depth: _depth,
            bucketDepth: _bucketDepth,
            immutableFlag: _immutable,
            lastUpdatedBlockNumber: uint64(block.number),
            normalisedBalance: _normalisedBalance
        });

        emit BatchCreated(_batchId, _totalAmount, _normalisedBalance, _owner, _depth, _bucketDepth, _immutable);
    }

    // ----------------------------- Pot accounting ------------------------------

    /**
     * @dev Bring the pot up to date: first up to the start of the current round, then up to this block.
     * Close at most `limit` expiry buckets.
     */
    function _account(uint256 limit) internal {
        uint256 closed = _closeRound(limit);
        if (roundStart == _currentRoundStart()) {
            _charge(currentTotalOutPayment(), limit - closed);
        }
    }

    function _currentRoundStart() internal view returns (uint256) {
        return block.number - (block.number % ROUND_LENGTH);
    }

    /**
     * @dev At the first update in a round, charge the batches up to the start of the round. The pot is then what
     * the batches paid in the completed rounds, and the next winner gets it. The price did not change since the
     * start of the round, because setPrice calls this function first.
     */
    function _closeRound(uint256 limit) internal returns (uint256 closed) {
        uint256 start = _currentRoundStart();
        if (roundStart == start) {
            return 0;
        }
        uint256 outPayment = currentTotalOutPayment() - (block.number - start) * lastPrice;
        closed = _charge(outPayment, limit);
        // If the limit stopped the charge, the next update continues it.
        if (lastExpiryBalance == outPayment) {
            roundStart = uint64(start);
            claimablePot = pot;
        }
    }

    /**
     * @dev Add to the pot what the batches pay while the outpayment goes from lastExpiryBalance to `to`. Close at
     * most `limit` expiry buckets. If the limit stops it, lastExpiryBalance stays at the start of the last closed
     * expiry bucket. Returns the number of closed expiry buckets.
     */
    function _charge(uint256 to, uint256 limit) internal returns (uint256 closed) {
        uint256 from = lastExpiryBalance;
        if (to <= from) {
            return 0;
        }
        uint256 end = to / EXPIRY_BUCKET_WIDTH + 1;
        uint256 live = validChunkCount;
        uint256 paid;
        uint256 b = _nextExpiryBucket(from / EXPIRY_BUCKET_WIDTH + 1, end);
        while (b < end) {
            if (closed == limit) {
                to = from;
                break;
            }
            // All live batches pay up to the start of expiry bucket b. There, the batches of expiry bucket b expire.
            paid += live * (b * EXPIRY_BUCKET_WIDTH - from);
            from = b * EXPIRY_BUCKET_WIDTH;
            live -= expiryBuckets[b];
            delete expiryBuckets[b];
            expiryBucketBitmap[b >> 8] &= ~(uint256(1) << (b & 255));
            unchecked {
                ++closed;
            }
            b = _nextExpiryBucket(b + 1, end);
        }
        pot += paid + live * (to - from);
        lastExpiryBalance = to;
        validChunkCount = live;
    }

    /// @dev The first expiry bucket in use in [from, to), or `to`.
    function _nextExpiryBucket(uint256 from, uint256 to) internal view returns (uint256) {
        while (from < to) {
            uint256 word = expiryBucketBitmap[from >> 8] >> (from & 255);
            if (word != 0) {
                // index of the lowest set bit
                uint256 i;
                if (word & type(uint128).max == 0) (i, word) = (i + 128, word >> 128);
                if (word & type(uint64).max == 0) (i, word) = (i + 64, word >> 64);
                if (word & type(uint32).max == 0) (i, word) = (i + 32, word >> 32);
                if (word & type(uint16).max == 0) (i, word) = (i + 16, word >> 16);
                if (word & type(uint8).max == 0) (i, word) = (i + 8, word >> 8);
                if (word & 15 == 0) (i, word) = (i + 4, word >> 4);
                if (word & 3 == 0) (i, word) = (i + 2, word >> 2);
                if (word & 1 == 0) i += 1;
                return from + i < to ? from + i : to;
            }
            from = ((from >> 8) + 1) << 8;
        }
        return to;
    }

    /// @dev A live batch with `size` chunks gets the normalised balance `balance`. Call `_account` first.
    function _add(uint256 size, uint256 balance) internal {
        uint256 b = balance / EXPIRY_BUCKET_WIDTH;
        validChunkCount += size;
        expiryBuckets[b] += size;
        expiryBucketBitmap[b >> 8] |= uint256(1) << (b & 255);
    }

    /// @dev A live batch with `size` chunks leaves the normalised balance `balance`. Call `_account` first.
    function _remove(uint256 size, uint256 balance) internal {
        uint256 b = balance / EXPIRY_BUCKET_WIDTH;
        validChunkCount -= size;
        expiryBuckets[b] -= size;
        if (expiryBuckets[b] == 0) {
            expiryBucketBitmap[b >> 8] &= ~(uint256(1) << (b & 255));
        }
    }
}
