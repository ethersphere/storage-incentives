# Deployment Checklist

Use this document for each deployment of a new contract version, on mainnet and on testnet.

These three rules are the most important part. Check them at each deployment, and at any other time:

1. **One unpaused version.** Two versions of the same contract must never be unpaused at the same time.
2. **No deployer admin.** The deployer must not be an admin of a contract, current or old.
3. **No old roles on current contracts.** An old version must hold no role on a current contract. If it holds one, revoke the role.

A contract version is one deployed instance of a contract at one address.
A paused contract rejects its main functions.
The current version is the version that the network uses. All other versions are old versions.

How to use this document:

1. Read [The three rules](#the-three-rules).
2. Copy the section [Checklist](#checklist) into the deployment PR.
3. Do the items in their sequence. Mark each item when it is complete.
4. If an item fails, stop. Correct the problem before you continue.

## Terms

- **Node**: a Swarm storage node. Bee is the node software.
- **Round**: a fixed number of blocks (152). In each round, nodes play the Redistribution game in three phases: `commit`, `reveal` and `claim`.
- **Pot**: the BZZ that PostageStamp collects from postage batches. The winner of a round gets the pot.
- **Contract version**: one deployed instance of a contract at one address. A new deployment of the same contract is a new version. The old version stays on the chain.
- **Paused**: a state in which a contract rejects its main functions. For example, a paused Redistribution rejects `commit`, `reveal` and `claim`. PriceOracle has no `paused()` function. It uses `isPaused()`, and when it is paused, price changes have no effect.
- **Role**: a permission on a contract. The contracts use OpenZeppelin AccessControl, which stores each role as `keccak256` of its name.
- **Admin**: the holder of `DEFAULT_ADMIN_ROLE` (value `0x00…00`). The admin can grant and revoke all other roles, and can pause and unpause the contract. On PostageStamp, pause and unpause need `PAUSER_ROLE`.
- **Deployer**: the account that sends the deployment transaction. The constructor gives the admin role to this account.
- **Multisig**: the Safe wallet that controls the contracts. A multisig transaction needs signatures from more than one owner. The owners are the signers. A Safe batch puts many calls into one transaction, so all calls execute in the same block or none execute.
  - Mainnet (Gnosis): `0xD5C070FEb5EA883063c183eDFF10BA6836cf9816`
  - Testnet (Sepolia): `0x265ea98Df7E5B4BE66584E352B069AD9F91d8966`. At this time, this account is a single key and not a Safe. For testnet, read "multisig" as "this account".
- **Switch**: the multisig batch that stops the old version and starts the new version.

## The three rules

These rules have priority over all other items in this document.
The `check-deployment` task checks the three rules and prints one result for each rule (see [The check-deployment task](#the-check-deployment-task)).

### Rule 1: one unpaused version

**Two versions of the same contract must never be unpaused at the same time.**

Two Redistribution versions use the same StakeRegistry, PostageStamp and PriceOracle.
Each version accepts commits and claims, and each version can pay the pot to a winner.
A node can play on the version with fewer players and win most of the rounds there.
Also, PriceOracle accepts one price change for each round, so the second claim in a round fails.
The same type of problem can occur for each contract that holds a role on another contract.

To obey Rule 1:

1. The deployer pauses a new version in the first transaction after its deployment.
2. Only the multisig unpauses a new version, and only in the switch.
3. The multisig does the switch in one Safe batch. The batch pauses the old version and unpauses the new version in the same transaction.
4. An old version stays paused.

Note: the constructors start the contracts unpaused.
Thus a new version is unpaused from its deployment until the deployer pauses it.
In this time, the new version holds no role on the other contracts, so it cannot pay the pot or change the price.
Keep this time as short as possible.

Note for testnet: the testnet account is not a Safe, so it cannot send a batch.
Send the calls of the switch as separate transactions, in the same sequence.
The sequence obeys Rule 1, because the first call pauses the old version and the last call unpauses the new version.

### Rule 2: no deployer admin

**The deployer must not be an admin of a contract, current or old. Only the multisig is an admin.**

The key of the deployer is on a computer, so it is less safe than the multisig.
An admin can unpause a contract and can grant roles.
Thus a deployer that is the admin of an old version can start that version again, without the multisig.

To obey Rule 2:

1. After the deployment, the deployer grants the admin role to the multisig.
2. Then the deployer renounces its admin role. On PostageStamp, it also renounces `PAUSER_ROLE`.
3. Check the old versions also. A deployer that is the admin of an old version must renounce the role.

### Rule 3: no old roles on current contracts

**On a current contract, only the holders in the role table hold a role. An old version must hold no role on a current contract.**

A role on a current contract gives access to the data and the BZZ of that contract.
For example, `REDISTRIBUTOR_ROLE` on PostageStamp lets the holder pay the pot.
An old version that keeps such a role is safe only while it is paused.

To obey Rule 3:

1. A new version gets its roles on the other contracts only in the switch.
2. The switch revokes each role of the old version on the current contracts.
3. If an old version holds a role on a current contract, revoke the role with a multisig transaction.

### What you do not need to check

You do not need to check the roles that other accounts hold on an old version that is paused.
For example, an old Redistribution can hold `PRICE_UPDATER_ROLE` on an old PriceOracle.
These roles have no effect on the current contracts.
For an old version, check only two points: it is paused (Rule 1), and only the multisig is its admin (Rule 2).

## Role table

This table shows the correct role holders.
No other account holds one of these roles.

| Contract       | Role                 | Holder         |
| -------------- | -------------------- | -------------- |
| PostageStamp   | `DEFAULT_ADMIN_ROLE` | Multisig       |
| PostageStamp   | `PAUSER_ROLE`        | Multisig       |
| PostageStamp   | `PRICE_ORACLE_ROLE`  | PriceOracle    |
| PostageStamp   | `REDISTRIBUTOR_ROLE` | Redistribution |
| StakeRegistry  | `DEFAULT_ADMIN_ROLE` | Multisig       |
| StakeRegistry  | `REDISTRIBUTOR_ROLE` | Redistribution |
| PriceOracle    | `DEFAULT_ADMIN_ROLE` | Multisig       |
| PriceOracle    | `PRICE_UPDATER_ROLE` | Redistribution |
| Redistribution | `DEFAULT_ADMIN_ROLE` | Multisig       |

The names PriceOracle and Redistribution in the column "Holder" mean the current version of that contract.
The deployer holds no role on any contract (Rule 2).
An old version holds no role on a current contract (Rule 3).

## Checklist

The items are for the replacement of Redistribution, which is the usual deployment.
For a different contract, read [Replacement of a different contract](#replacement-of-a-different-contract) first.

### 1. Before the deployment

- [ ] The release PR is in `master`, and CI (the automatic tests on GitHub) passes.
- [ ] `npx hardhat check-deployment --network <network>` passes for the three rules. This shows that the start state is correct.
- [ ] You wrote the address of the old version into the deployment PR. The old version is the current version in `<network>_deployed.json`.
- [ ] The Bee team and the signers of the multisig agreed on the time of the switch. Nodes on an old Bee release cannot play after the switch. Nodes on the new Bee release cannot play before the switch.

### 2. After the deployment, before the switch

- [ ] The deployer paused the new version in the first transaction after the deployment.
- [ ] The deployer granted `DEFAULT_ADMIN_ROLE` on the new version to the multisig.
- [ ] The deployer renounced `DEFAULT_ADMIN_ROLE` on the new version. Do this only after the multisig has the role. If the deployer renounces first, nobody can control the contract.
- [ ] `<network>_deployed.json` contains the address of the new version.
- [ ] `npx hardhat check-deployment --network <network> --stage before --old Redistribution=<old address>` passes. Read the output and confirm that it shows these points:
  - [ ] Rule 1: the new version is paused.
  - [ ] Rule 2: the multisig is the admin of the new version, and no other account is an admin.
  - [ ] Rule 3: the new version holds no role. The old version still holds its roles, and no other old version holds a role.
  - [ ] The new version points to the current StakeRegistry, PostageStamp and PriceOracle.
- [ ] The source code of the new version is verified on the block explorers, the websites that show the chain data (`npx hardhat verify-deployments --network <network>`).
- [ ] The release tag and the ABI package contain the address of the new version. The ABI package is `go-storage-incentives-abi`. Bee uses it to find the contracts.
- [ ] The Bee release that uses the new version is available.
- [ ] The switch batch is ready (see section 3). A simulation of the batch passes, for example in the Safe interface.
- [ ] A second signer compared each call of the switch batch with the role table: the contract, the function, the role and the address.
- [ ] The rollback batch is ready. It does the switch in the opposite direction: pause the new version, revoke its roles, grant the roles to the old version, unpause the old version.

### 3. The switch (one multisig batch)

The batch contains these calls in this sequence:

1. Pause the old version.
2. Revoke each role of the old version (see the role table).
3. Grant each role to the new version (see the role table).
4. Unpause the new version.

- [ ] Directly before the signers execute the batch, the `check-deployment` command of section 2 passes again.
- [ ] The multisig executed the batch in one transaction.

### 4. After the switch

- [ ] `npx hardhat check-deployment --network <network>` passes. Read the output and confirm that it shows these points:
  - [ ] Rule 1: the old version is paused and the new version is unpaused. Each contract has one unpaused version.
  - [ ] Rule 2: the multisig is the admin of each current version. The deployer is not an admin on any version, old or new.
  - [ ] Rule 3: the new version holds all of its roles from the role table. No old version holds a role on a current contract.
- [ ] In the first full round after the switch, a node completed `commit`, `reveal` and `claim` on the new version. Find the transactions in the block explorer.
- [ ] The deployment status in `docs/DEPLOYMENT.md` contains the new address.

If the new version does not operate correctly, execute the rollback batch.
Then do the items of this section for the old version.

## Replacement of a different contract

A contract gets the addresses of the other contracts in its constructor.
It cannot change these addresses later.
Thus, when you replace a contract, you must also replace each contract that points to it:

| New contract  | Contracts that you must also replace       |
| ------------- | ------------------------------------------ |
| PriceOracle   | StakeRegistry, Redistribution              |
| StakeRegistry | Redistribution                             |
| PostageStamp  | PriceOracle, StakeRegistry, Redistribution |

The checklist applies to each new contract, with these changes:

- Each new version must be paused before the switch, and the multisig must be its admin. On a new PostageStamp, the multisig must also have `PAUSER_ROLE`.
- The role table also applies to the roles on a new version. Add the grants of these roles to the switch batch.
- Give each old version to the task: `--old PriceOracle=<address>,StakeRegistry=<address>`. The task cannot find an old PostageStamp or an old StakeRegistry without this parameter.
- A new StakeRegistry or PostageStamp does not contain the stakes or the postage batches of the old version. This document does not include a plan to move that data.

## The check-deployment task

The `check-deployment` task does the on-chain checks of this document in one command.
It exits with an error code if a check fails.
For the parameters, see [tasks/README.md](../tasks/README.md#check-deployment-task).

```bash
# Normal state, and the state after the switch
npx hardhat check-deployment --network mainnet

# After the deployment, before the switch
npx hardhat check-deployment --network mainnet --stage before --old Redistribution=<old address>
```

The task reads each `RoleGranted` and `RoleRevoked` event of the contracts.
Thus it knows all holders of each role, and it finds the old versions without a list.

The task checks these points:

- **Rule 1**: each contract has a maximum of one unpaused version.
- **Rule 2**: the multisig is the admin of each current version. No other account is an admin or a pauser of a version, current or old.
- **Rule 3**: each role in the role table has the correct holder, and no other holder. Thus no old version holds a role on a current contract.
- **Other checks**: the current versions are unpaused and the old versions are paused. With `--stage before`, the new version is paused. The multisig is a contract. On mainnet, a multisig that is a single key is an error. On other networks, the task shows a warning. Each contract points to the current versions of the other contracts.

The task ends with a summary that shows one result for each rule.
The task shows the roles on an old version as information only (see [What you do not need to check](#what-you-do-not-need-to-check)).

The task cannot check these points, so you must check them:

- The source code is verified.
- The release tag and the ABI package contain the new address.
- The Bee release is available.
- A node completed a full round on the new version.

## Commands for a manual check

Use these commands to do one check by hand.
The commands use `cast`, the command-line tool of Foundry.
Set the variables first:

```bash
RPC=https://rpc.gnosischain.com
ADMIN=0x0000000000000000000000000000000000000000000000000000000000000000
```

Check if a contract is paused:

```bash
cast call <contract> 'paused()(bool)' --rpc-url $RPC
```

Check if PriceOracle is paused:

```bash
cast call <priceOracle> 'isPaused()(bool)' --rpc-url $RPC
```

Check if an account is the admin of a contract:

```bash
cast call <contract> 'hasRole(bytes32,address)(bool)' $ADMIN <account> --rpc-url $RPC
```

Check if an account holds a named role:

```bash
cast call <contract> 'hasRole(bytes32,address)(bool)' $(cast keccak REDISTRIBUTOR_ROLE) <account> --rpc-url $RPC
```

Check which contracts a contract points to:

```bash
cast call <redistribution> 'Stakes()(address)' --rpc-url $RPC
cast call <redistribution> 'PostageContract()(address)' --rpc-url $RPC
cast call <redistribution> 'OracleContract()(address)' --rpc-url $RPC
cast call <priceOracle> 'postageStamp()(address)' --rpc-url $RPC
cast call <stakeRegistry> 'OracleContract()(address)' --rpc-url $RPC
```
