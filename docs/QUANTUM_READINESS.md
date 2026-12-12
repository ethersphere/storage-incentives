# Quantum readiness

This document examines the storage incentives contracts on `master` for attacks by a quantum computer. It lists each cryptographic primitive that the contracts use. For each primitive, it tells if the primitive is safe, what fails if it is not safe, and what must change.

The scope is the contracts that `master` deploys on Gnosis Chain:

- `PostageStamp` (`src/PostageStamp.sol`)
- `StakeRegistry` (`src/Staking.sol`)
- `Redistribution` (`src/Redistribution.sol`)
- `PriceOracle` (`src/PriceOracle.sol`)
- The libraries `ChunkProof`, `TransformedChunkProof` and `Signatures` (`src/Util`)

## 1. Summary

The hash function is safe. The signatures are not safe.

| Primitive                                             | Where                          | Status | Change needed                             |
| ----------------------------------------------------- | ------------------------------ | ------ | ----------------------------------------- |
| keccak256                                             | All contracts                  | Safe   | No                                        |
| ECDSA signatures of postage stamps                    | `Redistribution.stampFunction` | Fails  | Yes, with a Swarm protocol change         |
| ECDSA signatures of single-owner chunks               | `Redistribution.socFunction`   | Fails  | Yes, with a Swarm protocol change         |
| ECDSA keys of Ethereum accounts (`msg.sender`, roles) | All contracts                  | Fails  | Yes, but the chain must change first      |
| `block.prevrandao`                                    | `Redistribution`               | Fails  | No contract change; the chain must change |

All failures come from elliptic-curve cryptography. The contracts do not use a hash in a way that a quantum computer breaks.

## 2. Terms

- **Quantum computer.** In this document, a large, error-corrected machine that can run the two algorithms below. Such a machine does not exist today.
- **Shor's algorithm.** A quantum algorithm that computes a private key from its public key on an elliptic curve. It breaks all elliptic-curve signatures. A larger curve does not help.
- **Grover's algorithm.** A quantum algorithm that makes a brute-force search faster. A search of 2^n values takes about 2^(n/2) steps.
- **Hash function.** A function that maps data of any length to a fixed-length value, the hash. The contracts use one hash function: keccak256, with a 256-bit output.
- **Preimage.** An input that gives a specified hash.
- **Collision.** Two different inputs that give the same hash.
- **ECDSA on secp256k1.** The signature scheme of Ethereum accounts. The `ecrecover` function gets the signer address from a signature and a message hash. Each signature discloses the public key of the signer.
- **BLS signature.** A signature scheme on the BLS12-381 elliptic curve. Validators of Ethereum and Gnosis Chain use it.
- **`prevrandao`.** A random value of each block. Validators make it from their BLS signatures.
- **Post-quantum signature.** A signature scheme that Shor does not break. Examples are hash-based schemes (SPHINCS+) and lattice-based schemes (ML-DSA, also called Dilithium).
- **Schelling game.** The game in `Redistribution`. In each round, nodes of one neighbourhood send a commit (a hash that hides their answer), then a reveal (the answer). The contract selects a "truth" and a winner from the reveals. The winner sends a claim with proofs.
- **Overlay.** The address of a node in the Swarm network. It decides the neighbourhood of the node.
- **Postage batch and stamp.** A user buys a batch to pay for storage. The batch owner signs a stamp for each chunk. The stamp shows that the batch pays for the chunk.
- **Single-owner chunk.** A chunk whose address comes from an owner address and an identifier. The owner signs the chunk. Swarm feeds (data that the owner updates) use these chunks.
- **BMT.** The binary Merkle tree that gives the address of a chunk. The claim proves that a chunk segment is in a chunk with a BMT inclusion proof.

## 3. How a quantum computer attacks each kind of primitive

**Hash functions.** Only Grover applies. Grover halves the security level in bits. keccak256 keeps about 128 bits of preimage security. Collision search gets less speedup than preimage search. For keccak256, collision security stays above 2^85 in theory and near 2^128 in practice. Both levels are safe.

**Elliptic-curve signatures.** Shor applies. When the public key is known, Shor computes the private key. The only fix is a different signature scheme.

## 4. What is safe and needs no change

### 4.1 keccak256

All uses of keccak256 keep the full 256-bit output for security checks. With Grover, each use keeps about 128 bits of security.

| Use                                                       | Location                                              | Property that the use needs                 |
| --------------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------- |
| BMT inclusion proofs                                      | `src/Util/ChunkProof.sol:74`, `:83`, `:85`            | Second preimage                             |
| Transformed BMT proofs (BMT with a round key)             | `src/Util/TransformedChunkProof.sol:82`, `:92`, `:94` | Second preimage                             |
| Single-owner chunk address                                | `src/Redistribution.sol:1121`                         | Second preimage                             |
| Transformed address of a single-owner chunk in the sample | `src/Redistribution.sol:629`                          | Second preimage                             |
| Message hash of stamps and single-owner chunks            | `src/Util/Signatures.sol:14`, `:36`, `:74`            | Collision                                   |
| Commit hash (`wrapCommit`)                                | `src/Redistribution.sol:898`                          | Preimage (the commit hides a 256-bit nonce) |
| Seed update and seed for skipped rounds                   | `src/Redistribution.sol:675`, `:717`, `:733`          | Preimage                                    |
| Truth and winner selection                                | `src/Redistribution.sol:540`, `:954`, `:1019`         | Preimage                                    |
| Batch ID                                                  | `src/PostageStamp.sol:205`                            | Collision                                   |
| Overlay address                                           | `src/Staking.sol:124`                                 | Collision                                   |
| Role IDs                                                  | `PostageStamp`, `PriceOracle`, `Staking` constants    | None (fixed labels)                         |

### 4.2 Short values that are safe

Some checks use only a part of a hash. These checks do not depend on the cost of a search, so Grover does not change the result.

- **Selection random numbers (`MAX_H`).** The truth and winner selection keep only the low 128 bits of a hash (`src/Redistribution.sol:159`). The input is the seed. A participant cannot select the seed, so a search does not help.
- **Overlay neighbourhood.** The owner selects the nonce in `keccak256(owner, networkId, nonce)`. Thus a node can search for an overlay in a specific neighbourhood. It must match about 10 to 20 bits, so the search is already cheap without a quantum computer. The rules of the game, not the cost of the search, control this.
- **Reserve size estimate.** `estimateSize` (`src/Redistribution.sol:1142`) checks that the last sample value is less than `sampleMaxValue`. That bound is about 2^-16.5 of the full 256-bit range. The protection is the Schelling game: a node whose sample differs from its neighbours is frozen when an honest truth is selected.

### 4.3 Proof logic

The checks in `inclusionFunction`, `stampFunction` (the batch, index and bucket part), `estimateSize` and `inProximity` use only hashes and integer comparisons. They need no change.

## 5. What fails and what must change

The list is in order of impact, the highest first.

### 5.1 Postage stamp signatures

**Location.** `Signatures.postageVerify` (`src/Util/Signatures.sol:17`). `Redistribution.stampFunction` calls it for each of the three chunks of a claim.

**Attack.** Each stamp is public in the Swarm network. With `ecrecover`, each stamp discloses the public key of the batch owner. Shor computes the private key of the batch owner.

**Result.**

- The attacker makes valid stamps for any chunk on the batch of another user. The new chunks then replace the chunks of the owner in the batch.
- In a claim, the attacker proves chunks with a batch that it did not pay for. Then the claim does not prove that the stored data is paid data.
- The batch owner key is also an Ethereum account key. Thus the attacker also gets the account (section 5.3).

**What must change.**

1. Bee must sign stamps with a post-quantum signature scheme.
2. `Signatures.postageVerify` must check that scheme on chain.
3. A batch must store a post-quantum public key, or a hash of it, next to the owner address.

Post-quantum signatures are large. ML-DSA signatures are about 2.4 KB. SPHINCS+ signatures are about 8 to 50 KB. A claim holds three stamps, so the gas cost of `claim` increases much. Measure this cost before a selection.

### 5.2 Single-owner chunk signatures

**Location.** `Signatures.socVerify` (`src/Util/Signatures.sol:77`). `Redistribution.socFunction` calls it.

**Attack.** Each single-owner chunk signature discloses the public key of its owner. Shor computes the private key.

**Result.** The attacker writes new single-owner chunks for the victim, for example to change the feeds of the victim. In a claim, a false single-owner chunk passes the check.

**What must change.** The same change as section 5.1: a post-quantum signature in Bee and a new check in `socVerify`. The address formula `keccak256(identifier, owner)` must then use the post-quantum key, or a hash of it, in place of the Ethereum address.

### 5.3 Ethereum accounts

**Location.** All contracts authenticate with `msg.sender`. `PostageStamp`, `PriceOracle`, `StakeRegistry` and `Redistribution` use `AccessControl` roles.

**Attack.** An account discloses its public key in its first transaction. Shor computes the private key.

**Result.**

| Account                                       | What the attacker gets                                                                                                     |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Admin (`DEFAULT_ADMIN_ROLE`) of each contract | All admin functions: roles, pause, parameters, `sampleMaxValue`, freeze parameters                                         |
| `PRICE_UPDATER_ROLE`                          | The storage price (`PriceOracle.setPrice`)                                                                                 |
| `REDISTRIBUTOR_ROLE`, `PRICE_ORACLE_ROLE`     | The pot (`PostageStamp.withdraw`), stake freezes, and the price in `PostageStamp`                                          |
| Node owner                                    | `withdrawFromStake` (the surplus stake), `migrateStake` when paused, a new overlay, and the commits and claims of the node |
| Batch owner                                   | `topUp`, `increaseDepth`, and the stamps of the batch (section 5.1)                                                        |

**What must change.** The fix is at the chain level, in Gnosis Chain and Ethereum. The contracts can prepare now:

1. Keep each admin role in a multisig whose owner keys have not sent a transaction. An address that never signed does not disclose its public key.
2. Make sure that each role can move to a new address. Then the roles can move to smart accounts that check post-quantum signatures.
3. Make sure that a node can move its stake to a new owner address. Today `migrateStake` works only when the contract is paused.

### 5.4 Randomness from `prevrandao`

**Location.** `Redistribution.updateRandomness` (`src/Redistribution.sol:675`) and the freeze factor (`src/Redistribution.sol:554`).

**Attack.** Validators make `prevrandao` from BLS signatures. Shor computes the BLS keys of validators. Then the attacker knows future random values, and can change them with the keys of block proposers.

**Result.** The attacker controls the round anchor, the truth selection and the winner selection. But at that point, the consensus of the chain also fails.

**What must change.** No contract change. The chain must move to a post-quantum validator signature. Watch the Gnosis Chain plans.

## 6. Checklist

Use this list to examine `master` and each new change for quantum readiness.

1. Find each use of `ecrecover`, `Signatures.postageVerify` and `Signatures.socVerify`. Each one fails against a quantum computer.
2. Find each new elliptic-curve primitive: precompiles `0x06`, `0x07` and `0x08` (BN254), BLS12-381 precompiles, and Groth16 or KZG verifiers. Each one fails against a quantum computer.
3. Make sure that each hash in a security check has a full 256-bit output. Do not cut a hash to fewer than 256 bits before a check that a participant can search.
4. Make sure that each value that a participant can select (a nonce, an overlay, a chunk) does not let the participant search for a good hash. If it does, make sure that the game rules control the result, not the cost of the search.
5. Make sure that each role and each owner address can move to a new address.
6. Do not make a key or an owner address permanent in a new contract.

## 7. Recommendations

1. Do not change keccak256. It is safe.
2. Start a Swarm protocol discussion about post-quantum postage stamps and single-owner chunks. Include the gas cost of a claim with three larger signatures (sections 5.1 and 5.2).
3. Keep admin keys in multisigs with owner keys that have not signed a transaction (section 5.3).
4. Add a way for a node to move its stake to a new owner address while the contract runs (section 5.3).
5. Watch the Gnosis Chain and Ethereum plans for post-quantum accounts and validator signatures (sections 5.3 and 5.4).
