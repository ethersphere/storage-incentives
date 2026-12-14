# Postage gas comparison

Superbuckets cut the cost of 300 clustered expiries from 246,880 to 114,474 gas. Over those same 300 purchases, creating and maintaining the summaries cost an extra 2,509,452 gas in total. The saving goes to settlement while buyers pay more.

Percentages compare each result with master. ↓ means less gas and ↑ means more gas.

Packing reduces each batch and index node from three slots to two. The round start shares a slot with the price and block counters. At 300 batches, packing alone cut median purchase gas by 28.6%, top-up gas by 27.7% and depth-increase gas by 31.9%.

## Batch operations

Gas used per transaction with 30 or 300 depth-20 batches purchased in ascending balance order. Creation uses the upper median. Each top-up and depth increase starts from the same snapshot. The figures are medians across 29 positions, excluding the first batch because dilution would take it below the minimum.

| Operation | Master | Monetary buckets | Fixed rounds | Packed rounds | Hybrid | Superbuckets |
|---|---:|---:|---:|---:|---:|---:|
| First purchase | 269,827 | 233,762 (↓13.37%) | 238,236 (↓11.71%) | 191,496 (↓29.03%) | 256,923 (↓4.78%) | 257,838 (↓4.44%) |
| Create, 30 | 418,453 | 168,162 (↓59.81%) | 299,480 (↓28.43%) | 215,270 (↓48.56%) | 172,953 (↓58.67%) | 173,828 (↓58.46%) |
| Top up, 30 | 488,836 | 93,844 (↓80.80%) | 331,203 (↓32.25%) | 241,637 (↓50.57%) | 106,691 (↓78.17%) | 135,058 (↓72.37%) |
| Increase depth to 21, 30 | 491,778 | 102,815 (↓79.09%) | 300,316 (↓38.93%) | 214,056 (↓56.47%) | 123,311 (↓74.93%) | 125,061 (↓74.57%) |
| Create, 300 | 482,762 | 168,174 (↓65.16%) | 318,394 (↓34.05%) | 227,392 (↓52.90%) | 172,984 (↓64.17%) | 173,878 (↓63.98%) |
| Top up, 300 | 610,977 | 93,844 (↓84.64%) | 424,386 (↓30.54%) | 306,703 (↓49.80%) | 106,729 (↓82.53%) | 135,146 (↓77.88%) |
| Increase depth to 21, 300 | 651,343 | 102,815 (↓84.21%) | 483,126 (↓25.83%) | 329,046 (↓49.48%) | 105,839 (↓83.75%) | 107,607 (↓83.48%) |
| Set price within an open round | 52,686 | 52,708 (↑0.04%) | 55,019 (↑4.43%) | 53,325 (↑1.21%) | 53,321 (↑1.21%) | 53,321 (↑1.21%) |

## Round costs

One transaction calls `setPrice` and then `withdraw` through a minimal caller. This includes both postage operations, transaction overhead and the token transfer. It excludes winner selection, proofs and oracle calculations. The first price update in a new round can perform settlement, so measuring withdrawal alone misses work.

| Expired / total | Expiry window | Master | Monetary buckets | Fixed rounds | Packed rounds | Hybrid | Superbuckets |
|---|---|---:|---:|---:|---:|---:|---:|
| 0 / 30 | — | 106,564 | 83,354 (↓21.78%) | 88,678 (↓16.78%) | 85,196 (↓20.05%) | 87,527 (↓17.86%) | 87,527 (↓17.86%) |
| 30 / 30 | 50 blocks | 2,182,526 | 95,548 (↓95.62%) | 104,513 (↓95.21%) | 97,892 (↓95.51%) | 246,880 (↓88.69%) | 114,474 (↓94.75%) |
| 30 / 60 | 50 blocks | 2,528,657 | 95,620 (↓96.22%) | 133,873 (↓94.71%) | 120,911 (↓95.22%) | 245,045 (↓90.31%) | 112,608 (↓95.55%) |
| 100 / 100 | 50 blocks | 7,666,006 | 95,548 (↓98.75%) | 108,208 (↓98.59%) | 101,587 (↓98.67%) | 246,880 (↓96.78%) | 114,474 (↓98.51%) |
| 300 / 300 | 50 blocks | 24,258,328 | 95,548 (↓99.61%) | 110,055 (↓99.55%) | 103,434 (↓99.57%) | 246,880 (↓98.98%) | 114,474 (↓99.53%) |
| 0 / 300 | — | 113,752 | 83,354 (↓26.72%) | 88,678 (↓22.04%) | 85,196 (↓25.10%) | 87,527 (↓23.05%) | 87,527 (↓23.05%) |
| 30 / 60 | 150 blocks | 2,528,657 | 95,620 (↓96.22%) | 192,290 (↓92.40%) | 165,934 (↓93.44%) | 331,717 (↓86.88%) | 138,588 (↓94.52%) |
| 150 / 300 | 150 blocks | 12,866,611 | 95,620 (↓99.26%) | 217,771 (↓98.31%) | 184,623 (↓98.57%) | 548,612 (↓95.74%) | 178,759 (↓98.61%) |

Expiry starts 51 blocks before the round boundary. The 150-block window spans that boundary, so fixed rounds process expiries both before and after the cutoff. In the last row, monetary buckets reported the capacity of 203 batches at withdrawal. All exact implementations reported 150. All versions used identical purchase and claim blocks, but the amounts paid can differ. Master pays through the claim block, buckets defer final credits, and fixed rounds retain the open round's earnings.

## Separate transactions

Each row includes its own transaction overhead. These numbers should not be added to the combined figures above.

| 30 of 30 expire in 50 blocks | Master | Monetary buckets | Fixed rounds | Packed rounds | Hybrid | Superbuckets |
|---|---:|---:|---:|---:|---:|---:|
| First price update after boundary | 35,586 | 35,608 (↑0.06%) | 94,565 (↑165.74%) | 86,269 (↑142.42%) | 221,802 (↑523.28%) | 89,396 (↑151.21%) |
| Withdrawal one block after that update | 2,171,346 | 84,351 (↓96.12%) | 57,030 (↓97.37%) | 55,446 (↓97.45%) | 55,487 (↓97.44%) | 55,487 (↓97.44%) |
| Withdrawal without that update | 2,171,346 | 84,351 (↓96.12%) | 93,068 (↓95.71%) | 88,442 (↓95.93%) | 237,432 (↓89.07%) | 105,026 (↓95.16%) |

## Measurement details

Hardhat 2.22.19, Solidity 0.8.19, Paris target, 1,000 optimizer runs, OpenZeppelin 4.8.2, TestToken. Master is `0c35210`, monetary buckets are `5d56980` with width 2²¹, and fixed rounds use `2bd5416` before packing and `c1e8cc6` after packing. The hybrid (`3ce5a6d`) uses 2¹⁶-unit buckets with exact offsets. Superbuckets (`f15ab41`) group 16 of them. Price is 24,000 per block. The two claims occur 152 blocks apart at offset 100. Long-lived batches start at twice the minimum plus one tenth of the minimum per position. Top-ups add one minimum.

These are local receipt gas figures after refunds. Master ran out of gas in the 300-expiry workload at the default 30 million block limit. The comparison used a 100 million block limit so every case could finish. Refunds arrive after execution and cannot fund it.
