# PostageStamp Contract

## Overview

The `PostageStamp` contract manages postage stamp batches that users purchase to store chunks on the Swarm network. It implements a sophisticated price normalization system that tracks storage costs over time.

## Purpose

Users buy postage stamps (batches) upfront to pay for future data storage. The contract:
- Tracks batches with their storage capacity and balance
- Manages batch expiration based on price accumulation
- Collects the payments of the batches in a pot for redistribution
- Provides role-based access for price updates and withdrawals

## Key Concepts

### Normalized Balance

The contract uses a "normalized balance" system to track the actual storage cost accumulated over time:

```solidity
normalizedBalance = roundDown(currentTotalOutPayment() + initialBalancePerChunk)
```

- `totalOutPayment`: Accumulated per-chunk cost since contract deployment
- New batches are credited with current `totalOutPayment` as if they existed since inception
- When price changes, `totalOutPayment` is updated based on blocks elapsed
- `roundDown` moves the balance down to the start of a balance bucket. See [Balance Buckets](#balance-buckets)

### Batch Structure

```solidity
struct Batch {
    address owner;                    // Owner of the batch
    uint8 depth;                      // Total depth (2^depth = max chunks)
    uint8 bucketDepth;               // Bucket depth for addressing
    bool immutableFlag;              // Whether batch can be modified
    uint64 lastUpdatedBlockNumber;   // Block of the last update
    uint256 normalisedBalance;       // Normalized balance per chunk, a multiple of BUCKET
}
```

### Balance Buckets

The contract divides the normalized balance scale into balance buckets. Each balance bucket is `BUCKET = 2^21` units wide. A balance bucket is not the stamp bucket of a batch (`bucketDepth`).

- Each batch expires at the start of a balance bucket. The contract moves the end of a batch down to that point, and the user pays only up to it.
- For each balance bucket, `buckets(i)` is the number of chunks of the batches that expire at its start.
- `validChunkCount` is the number of chunks of all live batches. These chunks pay the pot.
- When the total cost reaches the start of a balance bucket, its chunks leave `validChunkCount`.
- A bitmap has one bit for each balance bucket. The contract reads it to find the next balance bucket in use.

The gas of a purchase does not depend on the number of batches.

The length of a balance bucket in blocks is `BUCKET / lastPrice`. At a price of 200,000, this is approximately 10 blocks.

### Pot

The pot holds what the batches paid and no winner got yet. It has two parts:

- `claimablePot`: the payments up to the start of the current round. The next winner gets this part. A round is 152 blocks of the `Redistribution` contract.
- The payments of the current round. They stay in the pot for the winner of a later round.

Thus the reward of a round is exactly what the valid batches paid for the completed rounds since the last claim.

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
- `_depth <= MAX_DEPTH` (64)

**Effects**:
- Moves the end of the batch down to the start of a balance bucket
- Transfers the tokens for the time up to that point. This is less than `_initialBalancePerChunk * 2^_depth` by a maximum of one balance bucket for each chunk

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
- `_topupAmountPerChunk` must be a minimum of one balance bucket, else the call reverts with `TopUpTooSmall()`

**Effects**:
- Transfers tokens from the caller for whole balance buckets only
- Updates normalized balance
- Moves the chunks of the batch to the new balance bucket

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
- Moves the end of the batch down to the start of a balance bucket. The remainder (less than one balance bucket for each chunk) stays in the contract and does not go to the pot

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
// The old price is valid up to the start of the round
close the last round
if (lastPrice != 0) {
    // Account for price accumulation since last update
    totalOutPayment = currentTotalOutPayment()
}
lastPrice = _price
lastUpdatedBlock = block.number
```

### Expiration Management

A batch expires when `currentTotalOutPayment()` reaches its normalized balance. No transaction is necessary: from that block, `batches(id)` and the other batch views return zero values.

#### expireLimited()
Calculates the pot up to the current block. Each function that changes batches or the pot does this too.

**Parameters**:
- `limit`: Maximum number of balance buckets to close (prevents gas limit issues)

**Logic**:
1. Find the next balance bucket in use that the total cost reached.
2. Add `validChunkCount * (start of the balance bucket - lastExpiryBalance)` to the pot.
3. Subtract the chunks of the balance bucket from `validChunkCount`, and delete the balance bucket.
4. Repeat steps 1 to 3 for each balance bucket, or until `limit`.
5. Add `validChunkCount * (currentTotalOutPayment - lastExpiryBalance)` to the pot.

The first update in a round does these steps up to the start of the round first. Then it copies the pot to `claimablePot`.

### Pot Withdrawal

#### withdraw()
Withdraws the claimable pot to a beneficiary.

**Parameters**:
- `beneficiary`: Address to receive the funds

**Requirements**:
- Only `REDISTRIBUTOR_ROLE` can call

**Effects**:
- Transfers `claimablePot` and sets it to 0
- Keeps the payments of the current round in the pot

### View Functions

#### remainingBalance(batchId)
Returns the unused balance per chunk for a batch.

#### currentTotalOutPayment()
Returns the total per-chunk cost since contract deployment.

#### totalPot()
Returns the amount that the next winner gets: the payments up to the start of the current round. It also calculates the pot up to the current block.

#### validChunkCount
Public variable: the chunks of all live batches at the last pot calculation.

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

- `expireLimited()` limits the number of balance buckets in one call to prevent gas limit issues
- A purchase, a top-up or a depth increase changes one or two balance buckets. The number of batches does not change this gas
- The contract reads one storage slot for each 256 balance buckets that it passes
- Bulk imports optimize gas usage (60-90 batches per transaction)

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
error TopUpTooSmall();                // Top-up is less than one balance bucket
error ZeroBalance();                  // Balance does not reach the start of a balance bucket
error NotBatchOwner();                // Caller is not batch owner
error PriceOracleOnly();              // Only price oracle can set price
error OnlyRedistributor();            // Only redistributor can withdraw
error OnlyPauser();                   // Only pauser can pause/unpause
```

