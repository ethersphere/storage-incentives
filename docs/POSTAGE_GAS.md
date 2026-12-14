# Postage gas comparison

The fixed-round version saves 95.2% against master when 30 batches expire together. Monetary buckets cost less to update. Fixed rounds give an exact capacity count at settlement and pay through a predictable cutoff.

## Batch operations

Gas used per transaction with 30 or 300 depth-20 batches purchased in ascending balance order. Creation uses the upper median. Each top-up and depth increase starts from the same snapshot. The figures are medians across 29 positions, excluding the first batch because dilution would take it below the minimum.

| Operation | Master | Monetary buckets | Fixed rounds |
|---|---:|---:|---:|
| First purchase | 269,827 | 233,762 | 238,236 |
| Create, 30 | 418,453 | 168,162 | 299,480 |
| Top up, 30 | 488,836 | 93,844 | 331,203 |
| Increase depth to 21, 30 | 491,778 | 102,815 | 300,316 |
| Create, 300 | 482,762 | 168,174 | 318,394 |
| Top up, 300 | 610,977 | 93,844 | 424,386 |
| Increase depth to 21, 300 | 651,343 | 102,815 | 483,126 |
| Set price within an open round | 52,686 | 52,708 | 55,019 |

## Round costs

One transaction calls `setPrice` and then `withdraw` through a minimal caller. This includes both postage operations, transaction overhead and the token transfer. It excludes winner selection, proofs and oracle calculations. The first price update in a new round can perform settlement, so measuring withdrawal alone misses work.

| Expired / total | Expiry window | Master | Monetary buckets | Fixed rounds |
|---|---|---:|---:|---:|
| 0 / 30 | — | 106,564 | 83,354 | 88,678 |
| 30 / 30 | 50 blocks | 2,182,526 | 95,548 | 104,513 |
| 30 / 60 | 50 blocks | 2,528,657 | 95,620 | 133,873 |
| 100 / 100 | 50 blocks | 7,666,006 | 95,548 | 108,208 |
| 300 / 300 | 50 blocks | 24,258,328 | 95,548 | 110,055 |
| 0 / 300 | — | 113,752 | 83,354 | 88,678 |
| 30 / 60 | 150 blocks | 2,528,657 | 95,620 | 192,290 |
| 150 / 300 | 150 blocks | 12,866,611 | 95,620 | 217,771 |

Expiry starts 51 blocks before the round boundary. The 150-block window spans that boundary, so fixed rounds process expiries both before and after the cutoff. In the last row, monetary buckets reported the capacity of 203 batches at withdrawal. Both other versions reported 150. All versions used identical purchase and claim blocks, but the amounts paid can differ. Master pays through the claim block, buckets defer final credits, and fixed rounds retain the open round's earnings.

## Separate transactions

Each row includes its own transaction overhead. These numbers should not be added to the combined figures above.

| 30 of 30 expire in 50 blocks | Master | Monetary buckets | Fixed rounds |
|---|---:|---:|---:|
| First price update after boundary | 35,586 | 35,608 | 94,565 |
| Withdrawal one block after that update | 2,171,346 | 84,351 | 57,030 |
| Withdrawal without that update | 2,171,346 | 84,351 | 93,068 |

## Measurement details

Hardhat 2.22.19, Solidity 0.8.19, Paris target, 1,000 optimizer runs, OpenZeppelin 4.8.2, TestToken. Master is `0c35210`, monetary buckets are `5d56980` with width 2²¹, and fixed rounds use this branch. Price is 24,000 per block. The two claims occur 152 blocks apart at offset 100. Long-lived batches start at twice the minimum plus one tenth of the minimum per position. Top-ups add one minimum.

These are local receipt gas figures after refunds. Master ran out of gas in the 300-expiry workload at the default 30 million block limit. The comparison used a 100 million block limit so every case could finish. Refunds arrive after execution and cannot fund it.
