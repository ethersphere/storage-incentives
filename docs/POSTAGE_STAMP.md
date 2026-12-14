# PostageStamp Contract

## Overview

The `PostageStamp` contract manages postage stamp batches that users purchase to store chunks on the Swarm network. It implements a sophisticated price normalization system that tracks storage costs over time.

## Purpose

Users buy postage stamps (batches) upfront to pay for future data storage. The contract:
- Tracks batches with their storage capacity and balance
- Manages batch expiration based on price accumulation
- Accumulates earned storage fees into a pot for redistribution
- Provides role-based access for price updates and withdrawals

## Key Concepts

### Normalized Balance

The contract uses a "normalized balance" system to track the actual storage cost accumulated over time:

```solidity
normalizedBalance = totalOutPayment + initialBalancePerChunk
```

- `totalOutPayment`: Accumulated per-chunk cost since contract deployment
- New batches are credited with current `totalOutPayment` as if they existed since inception
- When price changes, `totalOutPayment` is updated based on blocks elapsed

### Batch Structure

```solidity
struct Batch {
    address owner;                    // Owner of the batch
    uint8 depth;                      // Total depth (2^depth = max chunks)
    uint8 bucketDepth;               // Bucket depth for addressing
    bool immutableFlag;              // Whether batch can be modified
    uint64 lastUpdatedBlockNumber;   // Last update block
    uint256 normalisedBalance;       // Normalized balance per chunk
}
```

### Balance index

[Expiry.sol](../src/Expiry.sol) splits each normalized balance into a bucket number and a 16-bit offset. Equal balances share one slot. A second distinct offset activates a local binary trie. When only one offset remains, updates use the bucket directly again.

Each group of 16 consecutive buckets gets a one-slot superbucket summary when its second bucket becomes occupied. The bitmap records membership. The summary stores total chunks and their weighted normalized balance. Settlement can drop the whole group in one step. For a partial group it sums up to eight occupied headers on one side of the cutoff and derives the other side by subtraction. When only one bucket remains, the summary is removed. Detached child headers remain in storage and cannot be reused because cumulative expenditure only increases.

A hierarchy of bitmaps skips empty ranges. Settlement drops whole expired buckets and cuts only the last bucket at the exact offset. At outpayment `p`, live batches have `value - chunks * p` left to spend. The decrease in this amount funds the pot. Bucket width never rounds a payment or extends validity.

## Functions

### User Functions

#### createBatch()
Creates a new postage stamp batch.

**Parameters**:
- `_owner`: Address that will own the batch
- `_initialBalancePerChunk`: Balance to add per chunk
- `_depth`: Total batch depth (capacity = 2^depth)
- `_bucketDepth`: Bucket depth for chunk addressing
- `_nonce`: Random nonce for batch ID generation
- `_immutable`: Whether batch can be topped up later

**Requirements**:
- `_initialBalancePerChunk >= minimumInitialBalancePerChunk()` (24h minimum validity)
- `_bucketDepth >= minimumBucketDepth && _bucketDepth < _depth`
- Sufficient ERC20 token approval

**Returns**: `bytes32 batchId`

**Batch ID Generation**:
```solidity
batchId = keccak256(abi.encode(msg.sender, _nonce))
```

#### topUp()
Adds more balance to an existing batch.

**Parameters**:
- `_batchId`: ID of the batch to top up
- `_topupAmountPerChunk`: Additional balance per chunk

**Requirements**:
- Batch must exist and not be expired
- Batch depth must be > minimumBucketDepth
- New total balance must meet minimum validity

**Effects**:
- Transfers tokens from caller
- Updates normalized balance
- Moves the batch capacity to the new balance

#### increaseDepth()
Increases the depth (capacity) of a batch.

**Parameters**:
- `_batchId`: ID of the batch
- `_newDepth`: New depth value (must be larger than current)

**Requirements**:
- Caller must be batch owner
- `_newDepth > batch.depth`
- Batch must not be expired
- New balance per chunk must meet minimum validity

**Effects**:
- Doubles capacity for each additional depth level
- Redistributes existing balance across new capacity

### Admin Functions

#### copyBatch()
Manually creates a batch (for migrations).

**Parameters**: Same as `createBatch()`, plus `_batchId` (the specific ID to use)

**Requirements**:
- Only `DEFAULT_ADMIN_ROLE` can call
- Used during contract migrations to preserve batch data

#### copyBatchBulk()
Bulk import batches (for large migrations).

**Parameters**:
- `bulkBatches`: Array of ImportBatch structures

**Requirements**:
- Only `DEFAULT_ADMIN_ROLE` can call
- Processes 60-90 batches optimally
- Emits `CopyBatchFailed` event if batch import fails

### Price Management

#### setPrice()
Updates the price per chunk.

**Parameters**:
- `_price`: New price value

**Requirements**:
- Only `PRICE_ORACLE_ROLE` can call

**Logic**:
```solidity
if (lastPrice != 0) {
    // Account for price accumulation since last update
    totalOutPayment = currentTotalOutPayment()
}
lastPrice = _price
lastUpdatedBlock = block.number
```

### Expiration Management

#### settle()

Anyone can settle through the current block. The first settlement or price change in each 152-block round first closes all elapsed rounds at the current round's starting block. A price change records that boundary before replacing the old rate. Creation and depth changes settle before changing capacity. A top-up moves a still-live balance without changing capacity.

For a dense backlog, call `settleThrough(to)` with increasing cumulative outpayments. Each call advances from `lastExpiryBalance` up to the chosen amount. Before the current round has opened in the contract, the maximum is the outpayment at its starting block. After that, the maximum is the current outpayment. This prevents a partial settlement from paying open-round fees early.

Batch getters hide expired records immediately. Their IDs can be reused. Detached nodes and old batch records remain in storage. The former `expireLimited`, `expiredBatchesExist`, `firstBatchId` and `isBatchesTreeEmpty` methods are removed.

### Pot Withdrawal

#### withdraw()
Withdraws the accumulated pot to a beneficiary.

**Parameters**:
- `beneficiary`: Address to receive the funds

**Requirements**:
- Only `REDISTRIBUTOR_ROLE` can call

**Returns**: Transfers earnings from completed rounds up to the token balance. Skipped rounds roll forward. The open round stays in `pot`.

### View Functions

#### remainingBalance(batchId)
Returns the unused balance per chunk for a batch.

#### currentTotalOutPayment()
Returns the total per-chunk cost since contract deployment.

#### totalPot()
Calls `settle()` and returns the amount available for withdrawal.

#### validChunkCount
Live chunks at the last settlement.

#### minimumInitialBalancePerChunk()
Returns minimum balance for 24h validity: `minimumValidityBlocks * lastPrice`

## Events

```solidity
event BatchCreated(
    bytes32 indexed batchId,
    uint256 totalAmount,
    uint256 normalisedBalance,
    address owner,
    uint8 depth,
    uint8 bucketDepth,
    bool immutableFlag
);

event BatchTopUp(
    bytes32 indexed batchId,
    uint256 topupAmount,
    uint256 normalisedBalance
);

event BatchDepthIncrease(
    bytes32 indexed batchId,
    uint8 newDepth,
    uint256 normalisedBalance
);

event PriceUpdate(uint256 price);
event PotWithdrawn(address recipient, uint256 totalAmount);
```

## Roles

- **DEFAULT_ADMIN_ROLE**: Full admin access, can grant/revoke other roles
- **PRICE_ORACLE_ROLE**: Can update prices (typically PriceOracle contract)
- **REDISTRIBUTOR_ROLE**: Can withdraw pot (typically Redistribution contract)
- **PAUSER_ROLE**: Can pause/unpause the contract

## Deployment Configuration

```typescript
constructor(address _bzzToken, uint8 _minimumBucketDepth)
```

- `_bzzToken`: ERC20 token address for payments
- `_minimumBucketDepth`: Minimum bucket depth (typically 16)

## Pausability

The contract implements `Pausable` from OpenZeppelin:
- Pauses all user operations (createBatch, topUp, increaseDepth)
- Admin operations (setPrice, copyBatch) can still proceed
- Can be made immutable by renouncing Pauser and Admin roles

## Gas Considerations

See the [gas comparison](POSTAGE_GAS.md) for measurements.

- Each local trie node occupies one slot. The aggregate chunk count must stay below 2⁹⁶ and the sum of chunks times normalized balance below 2¹⁶⁰. Updates that exceed either bound revert.
- Normalized balances must fit in 127 bits. A local trie visits at most 16 forks. Settlement cost grows with occupied groups crossed.
- The first price update in a round can pay for closing prior rounds. Measure it together with withdrawal.

## Examples

### Creating a Batch

```solidity
// User approves tokens
ERC20(bzzToken).approve(postageStamp, amount);

// Create batch
bytes32 batchId = PostageStamp(postageStamp).createBatch(
    owner,
    1000000000000000,  // 0.001 tokens per chunk
    20,                  // depth = 2^20 = 1,048,576 chunks
    16,                  // bucketDepth
    keccak256("nonce"),  // unique nonce
    false                // mutable
);
```

### Topping Up a Batch

```solidity
PostageStamp(postageStamp).topUp(
    batchId,
    500000000000000  // add 0.0005 tokens per chunk
);
```

### Checking Batch Status

```solidity
uint256 remaining = PostageStamp(postageStamp).remainingBalance(batchId);
if (remaining > 0) {
    // Batch is still valid
}
```

## Related Contracts

- **PriceOracle**: Sets price via PRICE_ORACLE_ROLE
- **Redistribution**: Withdraws pot via REDISTRIBUTOR_ROLE
- **Token**: ERC20 token used for payments

## Security Considerations

1. Batch IDs are derived from transaction sender and nonce to prevent collisions
2. Minimum balance enforces 24h minimum batch validity
3. Normalized balance system prevents price manipulation attacks
4. Expiration process is atomic and gas-bounded
5. Admin functions protected by role-based access control

## Error Codes

```solidity
error ZeroAddress();                  // Owner cannot be zero
error InvalidDepth();                 // Invalid depth parameters
error BatchExists();                  // Batch ID already exists
error InsufficientBalance();         // Below minimum balance requirement
error BatchExpired();                 // Batch has expired
error BatchTooSmall();                // Depth too small for top-up
error NotBatchOwner();                // Caller is not batch owner
error PriceOracleOnly();              // Only price oracle can set price
error OnlyRedistributor();            // Only redistributor can withdraw
error OnlyPauser();                   // Only pauser can pause/unpause
```

