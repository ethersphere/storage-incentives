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
- `roundDown` moves the balance down to the start of an expiry bucket. See [Expiry Buckets](#expiry-buckets)

### Batch Structure

```solidity
struct Batch {
    address owner;                    // Owner of the batch
    uint8 depth;                      // Total depth (2^depth = max chunks)
    uint8 bucketDepth;               // Bucket depth for addressing
    bool immutableFlag;              // Whether batch can be modified
    uint64 lastUpdatedBlockNumber;   // Block of the last update
    uint256 normalisedBalance;       // Normalized balance per chunk, a multiple of EXPIRY_BUCKET_WIDTH
}
```

### Pot

The pot holds what the batches paid and no winner got yet.

A batch pays for time. For each block, a live batch pays `lastPrice` for each of its chunks. The batch pays for all its chunks, also when the owner did not use them.

`validChunkCount` is the number of chunks of all live batches. Thus for each block, the pot gets `validChunkCount * lastPrice`.

The contract cannot run in each block. At each transaction, it calculates the pot for the blocks since the last calculation.

When a batch expires, it paid its full balance. The expiry moves no tokens. Only `validChunkCount` decreases.

The pot has two parts:

- `claimablePot`: the payments up to the start of the current round. The next winner gets this part. A round is 152 blocks of the `Redistribution` contract.
- The payments of the current round. They stay in the pot for the winner of a later round.

Thus the reward of a round is exactly what the valid batches paid for the completed rounds since the last claim.

### Expiry Buckets

The contract must know when a batch expires, because then its chunks leave `validChunkCount`. The expiry buckets give this information. They hold no tokens and no payments.

The contract divides the normalized balance scale into expiry buckets. Each expiry bucket is `EXPIRY_BUCKET_WIDTH = 2^21` units wide. An expiry bucket is not the stamp bucket of a batch (`bucketDepth`).

The requested end of a batch is the point that its paid balance reaches.

- Each batch goes into the expiry bucket of its requested end. The batch expires at the start of that expiry bucket, and the user pays only up to that point.
- For each expiry bucket, `expiryBuckets(i)` is the number of chunks that expire at its start.
- When the total cost reaches the start of an expiry bucket, its chunks leave `validChunkCount`.
- A bitmap has one bit for each expiry bucket. The contract reads it to find the next expiry bucket in use.

#### Example

In this example, an expiry bucket is 10 blocks long. Batch A has 4 chunks, batch B has 2, batch C has 3 and batch D has 1.

```
requested end:  A            B   C         D
block:      135        145        155        165
             |----------|----------|----------|
expiry:      A          B, C       D
chunks:      4          5          1
```

Batch B has its requested end at block 150, so it expires at block 145. Batch C has its requested end at block 153, so it also expires at block 145.

The contract keeps one number for each expiry bucket: 4, 5 and 1. At the start of each expiry bucket, it subtracts that number from `validChunkCount`:

```
block:               135        145        155
                      |----------|----------|
validChunkCount:  10       6          1          0
```

From block 135 to block 145, the pot gets `6 * lastPrice` for each block. From block 145 to block 155, it gets `1 * lastPrice` for each block.

The number of batches in an expiry bucket does not change the gas. The contract does one subtraction for each expiry bucket.

#### Length of an Expiry Bucket

An expiry bucket is a fixed quantity of normalized balance, not a fixed time. Its length in blocks is `EXPIRY_BUCKET_WIDTH / lastPrice`. At a price of 200,000, this is approximately 10 blocks. If the price increases, the length decreases.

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
- Moves the end of the batch down to the start of an expiry bucket
- Transfers the tokens for the time up to that point. This is less than `_initialBalancePerChunk * 2^_depth` by a maximum of one expiry bucket for each chunk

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
- `_topupAmountPerChunk` must be a minimum of one expiry bucket, else the call reverts with `TopUpTooSmall()`

**Effects**:
- Transfers tokens from the caller for whole expiry buckets only
- Updates normalized balance
- Moves the chunks of the batch to the new expiry bucket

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
- Moves the end of the batch down to the start of an expiry bucket. The remainder (less than one expiry bucket for each chunk) stays in the contract and does not go to the pot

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
- `limit`: Maximum number of expiry buckets to close (prevents gas limit issues)

**Logic**:
1. Find the next expiry bucket in use that the total cost reached.
2. Add `validChunkCount * (start of the expiry bucket - lastExpiryBalance)` to the pot.
3. Subtract the chunks of the expiry bucket from `validChunkCount`, and delete the expiry bucket.
4. Repeat steps 1 to 3 for each expiry bucket, or until `limit`.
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

- `expireLimited()` limits the number of expiry buckets in one call to prevent gas limit issues
- A purchase, a top-up or a depth increase changes one or two expiry buckets. The number of batches does not change this gas
- The contract reads one storage slot for each 256 expiry buckets that it passes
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
error TopUpTooSmall();                // Top-up is less than one expiry bucket
error ZeroBalance();                  // Balance does not reach the start of an expiry bucket
error NotBatchOwner();                // Caller is not batch owner
error PriceOracleOnly();              // Only price oracle can set price
error OnlyRedistributor();            // Only redistributor can withdraw
error OnlyPauser();                   // Only pauser can pause/unpause
```

