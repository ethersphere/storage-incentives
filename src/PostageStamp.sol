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
 * Expiry and the pot use bucket sums, not a sorted list of the batches:
 * - The normalised balance scale is split into buckets of BUCKET units. For each bucket the contract keeps the
 *   chunks of the batches whose balance is in the bucket, and what these batches pay in their own bucket.
 * - liveSize is the chunks of the batches in the buckets after the current one. They pay the pot for each unit
 *   of outpayment.
 * - When the outpayment passes the end of a bucket, the batches of that bucket pay the rest of their balance,
 *   and the batches of the next bucket in use leave liveSize. A bitmap finds the next bucket in use.
 * - A purchase, a top-up or a depth increase changes one or two buckets. Nobody pays for the expiry of the
 *   batches of other users.
 * Each batch pays exactly its balance into the pot. The last part of a batch (less than one bucket) reaches the
 * pot when the outpayment passes the end of its bucket, so later than with a sorted list, never earlier.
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

    // Lottery pot at last update.
    uint256 public pot;

    // The outpayment up to which the pot is computed. Its bucket is the current bucket.
    uint256 public lastExpiryBalance;

    // Width of a bucket of the normalised balance scale, in units of outpayment per chunk.
    uint256 public constant BUCKET = 1 << 21;

    // Maximum batch depth, so that the chunk sums fit in the bucket fields.
    uint8 public constant MAX_DEPTH = 64;

    struct Bucket {
        // Chunks of the batches whose balance is in this bucket.
        uint96 size;
        // What these batches pay when the outpayment passes the end of the bucket:
        // the sum of chunks * (balance - max(start of the bucket, outpayment when the batch entered the bucket)).
        uint160 credit;
    }

    // Bucket index (normalised balance / BUCKET) to bucket.
    mapping(uint256 => Bucket) public buckets;

    // Bit b of word w is set when bucket w * 256 + b is in use.
    mapping(uint256 => uint256) internal bucketBitmap;

    // Chunks of the batches in the buckets after the current one. They pay the pot for each unit of outpayment.
    uint256 public liveSize;

    // Price from the last update.
    uint64 public lastPrice;

    // blocks in 24 hours ~ 24 * 60 * 60 / 5 = 17280
    uint64 public minimumValidityBlocks = 17280;

    // Block at which the last update occured.
    uint64 public lastUpdatedBlock;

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
        // If the batch entered the current bucket: outpayment at entry minus the start of the bucket, else 0.
        // Packed in the first slot with the fields above.
        uint24 entryOffset;
        // When was this batch last updated. The last 6 bytes of the first slot; enough for 2^48 blocks.
        uint48 lastUpdatedBlockNumber;
        // Normalised balance per chunk.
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
    error ZeroBalance(); // NormalisedBalance cannot be zero
    error AdministratorOnly(); // Only administrator can use copy method
    error BatchDoesNotExist(); // Batch does not exist or has expired
    error BatchExpired(); // Batch already expired
    error BatchTooSmall(); // Batch too small to renew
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

        uint256 totalAmount = _initialBalancePerChunk * (1 << _depth);
        if (!ERC20(bzzToken).transferFrom(msg.sender, address(this), totalAmount)) {
            revert TransferFailed();
        }

        _storeBatch(batchId, _owner, _depth, _bucketDepth, _immutable, _initialBalancePerChunk, totalAmount);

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

        uint256 totalAmount = _initialBalancePerChunk * (1 << _depth);
        _storeBatch(_batchId, _owner, _depth, _bucketDepth, _immutable, _initialBalancePerChunk, totalAmount);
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

        // per chunk balance multiplied by the batch size in chunks must be transferred from the sender
        uint256 totalAmount = _topupAmountPerChunk * (1 << batch.depth);
        if (!ERC20(bzzToken).transferFrom(msg.sender, address(this), totalAmount)) {
            revert TransferFailed();
        }

        _account(type(uint256).max);
        uint256 size = uint256(1) << batch.depth;
        _remove(size, batch.normalisedBalance, batch.entryOffset);
        batch.normalisedBalance = batch.normalisedBalance + (_topupAmountPerChunk);
        uint24 offset = _add(size, batch.normalisedBalance);

        batchData[_batchId].normalisedBalance = batch.normalisedBalance;
        if (offset != batch.entryOffset) {
            batchData[_batchId].entryOffset = offset;
        }
        emit BatchTopUp(_batchId, totalAmount, batch.normalisedBalance);
    }

    /**
     * @notice Increase the depth of an existing batch.
     * @dev Can only be called by the owner of the batch.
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
        _remove(uint256(1) << batch.depth, batch.normalisedBalance, batch.entryOffset);
        batch.normalisedBalance = currentTotalOutPayment() + newRemainingBalance;
        uint24 offset = _add(uint256(1) << _newDepth, batch.normalisedBalance);

        batchData[_batchId].depth = _newDepth;
        batchData[_batchId].entryOffset = offset;
        batchData[_batchId].lastUpdatedBlockNumber = uint48(block.number);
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
     * @notice Bring the pot up to date for a limited number of buckets.
     * @dev Can be used if bringing the pot up to date in one call would exceed the block gas limit.
     * Each bucket in use whose end the outpayment passed counts as one.
     * @param limit The maximum number of buckets to close.
     */
    function expireLimited(uint256 limit) public {
        _account(limit);
    }

    /**
     * @notice The current pot.
     */
    function totalPot() public returns (uint256) {
        _account(type(uint256).max);
        uint256 balance = ERC20(bzzToken).balanceOf(address(this));
        return pot < balance ? pot : balance;
    }

    /**
     * @notice Withdraw the pot, authorised callers only.
     * @param beneficiary Recieves the current total pot.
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
        pot = 0;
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
     * @notice Combined chunk capacity of the batches in the current bucket and in the later buckets,
     * at the last pot update. It includes the expired batches of the current bucket.
     */
    function validChunkCount() public view returns (uint256) {
        return liveSize + buckets[lastExpiryBalance / BUCKET].size;
    }

    /**
     * @notice Indicates whether the pot update must close buckets of expired batches.
     */
    function expiredBatchesExist() public view returns (bool) {
        uint256 target = currentTotalOutPayment() / BUCKET;
        return _nextBucket(lastExpiryBalance / BUCKET, target) < target;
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

    function _storeBatch(
        bytes32 _batchId,
        address _owner,
        uint8 _depth,
        uint8 _bucketDepth,
        bool _immutable,
        uint256 _initialBalancePerChunk,
        uint256 _totalAmount
    ) internal {
        if (_depth > MAX_DEPTH) {
            revert InvalidDepth();
        }

        uint256 normalisedBalance = currentTotalOutPayment() + (_initialBalancePerChunk);
        if (normalisedBalance == 0) {
            revert ZeroBalance();
        }

        _account(type(uint256).max);
        uint24 offset = _add(uint256(1) << _depth, normalisedBalance);

        // An expired batch with the same id is overwritten. Its chunks stay in its bucket until the bucket ends.
        batchData[_batchId] = Batch({
            owner: _owner,
            depth: _depth,
            bucketDepth: _bucketDepth,
            immutableFlag: _immutable,
            entryOffset: offset,
            lastUpdatedBlockNumber: uint48(block.number),
            normalisedBalance: normalisedBalance
        });

        emit BatchCreated(_batchId, _totalAmount, normalisedBalance, _owner, _depth, _bucketDepth, _immutable);
    }

    // ----------------------------- Pot accounting ------------------------------

    /**
     * @dev Add to the pot what the batches pay while the outpayment goes from lastExpiryBalance to the current
     * outpayment. Close at most `limit` buckets. If the limit stops it, lastExpiryBalance stays at the start
     * of the next bucket in use.
     */
    function _account(uint256 limit) internal {
        uint256 o = currentTotalOutPayment();
        uint256 acc = lastExpiryBalance;
        if (o <= acc) {
            return;
        }
        uint256 cur = acc / BUCKET;
        uint256 target = o / BUCKET;
        uint256 live = liveSize;
        uint256 _pot = pot;
        uint256 closed;
        while (cur < target) {
            if (closed == limit) {
                o = acc;
                break;
            }
            // The current bucket ends: the later batches pay up to its end, and its own batches pay the
            // rest of their balance.
            uint256 end = (cur + 1) * BUCKET;
            _pot += live * (end - acc);
            Bucket memory b = buckets[cur];
            if (b.size != 0) {
                _pot += b.credit;
                delete buckets[cur];
                bucketBitmap[cur >> 8] &= ~(uint256(1) << (cur & 255));
            }
            unchecked {
                ++closed;
            }
            // Go to the next bucket in use (or to the target). Its batches stop paying at its start.
            cur = _nextBucket(cur + 1, target);
            acc = cur * BUCKET;
            _pot += live * (acc - end);
            live -= buckets[cur].size;
        }
        _pot += live * (o - acc);
        lastExpiryBalance = o;
        liveSize = live;
        pot = _pot;
    }

    /// @dev The first bucket in use in [from, to), or `to`.
    function _nextBucket(uint256 from, uint256 to) internal view returns (uint256) {
        while (from < to) {
            uint256 word = bucketBitmap[from >> 8] >> (from & 255);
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

    /**
     * @dev A batch with `size` chunks gets the balance `balance`. Call `_account` first, so that
     * lastExpiryBalance is the current outpayment and `balance` is not less than it.
     * Returns the entry offset of the batch in its bucket.
     */
    function _add(uint256 size, uint256 balance) internal returns (uint24 offset) {
        uint256 acc = lastExpiryBalance;
        uint256 b = balance / BUCKET;
        uint256 start = b * BUCKET;
        Bucket storage bucket = buckets[b];
        if (start > acc) {
            // A later bucket: the batch pays for each unit of outpayment until the start of its bucket.
            liveSize += size;
        } else {
            // The current bucket: the batch pays nothing until the end of the bucket, and then its
            // balance from now.
            offset = uint24(acc - start);
        }
        bucket.size += uint96(size);
        bucket.credit += uint160(size * (balance - start - offset));
        bucketBitmap[b >> 8] |= uint256(1) << (b & 255);
    }

    /**
     * @dev A live batch with `size` chunks leaves the balance `balance` (top-up, depth increase). Call
     * `_account` first.
     */
    function _remove(uint256 size, uint256 balance, uint24 offset) internal {
        uint256 acc = lastExpiryBalance;
        uint256 b = balance / BUCKET;
        uint256 start = b * BUCKET;
        Bucket storage bucket = buckets[b];
        bucket.size -= uint96(size);
        bucket.credit -= uint160(size * (balance - start - offset));
        if (bucket.size == 0) {
            bucketBitmap[b >> 8] &= ~(uint256(1) << (b & 255));
        }
        if (start > acc) {
            liveSize -= size;
        } else {
            // The batch is in the current bucket: it stopped paying at the start of the bucket, or it
            // entered the bucket at start + offset. It pays now for the part of the bucket that is over.
            pot += size * (acc - start - offset);
        }
    }
}
