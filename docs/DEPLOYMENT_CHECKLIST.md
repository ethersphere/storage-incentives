# Deployment Checklist

Use this checklist for each deployment of a new contract version, on mainnet and on testnet.
Copy the checklist into the deployment PR.
Mark each item when you complete it.
Do not skip an item.
If an item fails, stop and fix the problem before you continue.

## Terms

- **Node**: a Swarm storage node. Bee is the node software.
- **Round**: a fixed number of blocks (152). In each round, nodes play the Redistribution game in three phases: `commit`, `reveal` and `claim`.
- **Pot**: the BZZ that PostageStamp collects from postage batches. The winner of a round gets the pot.
- **Contract version**: one deployed instance of a contract at one address. A new deployment of the same contract is a new version. The old version stays on the chain.
- **Paused**: a state in which a contract rejects its main functions. For example, a paused Redistribution rejects `commit`, `reveal` and `claim`. PriceOracle has no `paused()` function. It uses `isPaused()`, and when it is paused, price changes have no effect.
- **Role**: a permission on a contract. The contracts use OpenZeppelin AccessControl, which stores each role as `keccak256` of its name.
- **Admin**: the holder of `DEFAULT_ADMIN_ROLE` (value `0x00…00`). The admin can grant and revoke all other roles, and can pause and unpause the contract. On PostageStamp, pause and unpause need `PAUSER_ROLE`.
- **Deployer**: the account that sends the deployment transaction. The constructor gives the admin role to this account.
- **Multisig**: the Safe wallet that controls the contracts. A multisig transaction needs signatures from more than one owner. A Safe batch puts many calls into one transaction, so all calls execute in the same block or none execute.
  - Mainnet (Gnosis): `0xD5C070FEb5EA883063c183eDFF10BA6836cf9816`
  - Testnet (Sepolia): `0x265ea98Df7E5B4BE66584E352B069AD9F91d8966`
- **Switch**: the multisig batch that stops the old version and starts the new version.

## Rule 1: one unpaused version only

**Two versions of the same contract must never be unpaused at the same time.**
This rule has priority over all other items in this checklist.

Two Redistribution versions use the same StakeRegistry, PostageStamp and PriceOracle.
Each version accepts commits and claims, and each version can pay the pot to a winner.
A node can play on the version with fewer players and win most of the rounds there.
Also, PriceOracle accepts one price change for each round, so the second claim in a round fails.
The same type of problem can occur for each contract that holds a role on another contract.

To obey Rule 1:

1. A new version is paused from its deployment until the switch.
2. Only the multisig unpauses a new version.
3. The multisig does the switch in one Safe batch. The batch pauses the old version and unpauses the new version in the same transaction.
4. Do the Rule 1 check before and after each multisig transaction. The `check-deployment` task does this check (see [Commands for the checks](#commands-for-the-checks)).

Note: the constructors start the contracts unpaused.
Thus the deployer must pause the new version directly after the deployment, before the deployer gives the admin role to the multisig.

## Role table

This table shows the correct role holders.
When you replace a contract, each role that the old version holds moves to the new version.

| Contract | Role | Holder |
| --- | --- | --- |
| PostageStamp | `DEFAULT_ADMIN_ROLE` | Multisig |
| PostageStamp | `PAUSER_ROLE` | Multisig |
| PostageStamp | `PRICE_ORACLE_ROLE` | PriceOracle |
| PostageStamp | `REDISTRIBUTOR_ROLE` | Redistribution |
| StakeRegistry | `DEFAULT_ADMIN_ROLE` | Multisig |
| StakeRegistry | `REDISTRIBUTOR_ROLE` | Redistribution |
| PriceOracle | `DEFAULT_ADMIN_ROLE` | Multisig |
| PriceOracle | `PRICE_UPDATER_ROLE` | Redistribution |
| Redistribution | `DEFAULT_ADMIN_ROLE` | Multisig |

The deployer holds no role on any contract.
An old version holds no role on any contract.

## Checklist

### 1. Before the deployment

- [ ] The release PR is merged to `master`, and CI (the automatic tests on GitHub) passes.
- [ ] You know the address of each old version that the deployment replaces.
- [ ] `<network>_deployed.json` and `helper-hardhat-config.ts` contain the correct addresses of the contracts that stay.
- [ ] Rule 1 check: the old version is the only unpaused version of the contract.
- [ ] The Bee team knows the planned switch round. Nodes on an old Bee release cannot play after the switch.

### 2. After the deployment, before the switch

- [ ] The deployer paused the new version. Check `paused()` (or `isPaused()` on PriceOracle). It must return `true`.
- [ ] The new version points to the correct contracts. For Redistribution, check `Stakes()`, `PostageContract()` and `OracleContract()`. For PriceOracle, check `postageStamp()`.
- [ ] The multisig has `DEFAULT_ADMIN_ROLE` on the new version. On PostageStamp, the multisig also has `PAUSER_ROLE`.
- [ ] After the multisig check passes, the deployer renounced its roles on the new version. Do not renounce before the multisig check passes, because then nobody can control the contract.
- [ ] The deployer has no role on the new version.
- [ ] The source code of the new version is verified on the block explorers, the websites that show the chain data (`npx hardhat verify-deployments --network <network>`).
- [ ] The release tag and the ABI package contain the address of the new version. The ABI package is `go-storage-incentives-abi`. Bee uses it to find the contracts.
- [ ] `npx hardhat check-deployment --network <network> --stage before --old <Name>=<old address>` passes.
- [ ] The switch batch is ready. Each call has the correct contract, function, role and address. A simulation of the batch passes, for example in the Safe interface.

### 3. The switch (one multisig batch)

Put the calls into one Safe batch in this order:

1. Pause the old version.
2. Revoke each role of the old version (see the role table).
3. Grant each role to the new version (see the role table).
4. Unpause the new version.

### 4. After the switch

- [ ] The old version is paused.
- [ ] The new version is unpaused.
- [ ] Rule 1 check: the new version is the only unpaused version of the contract.
- [ ] The new version holds all of its roles from the role table.
- [ ] The old version holds no role on any contract.
- [ ] The deployer is not an admin on any contract, old or new.
- [ ] The multisig is the admin of each new version.
- [ ] `npx hardhat check-deployment --network <network> --old <Name>=<old address>` passes.
- [ ] In the first full round after the switch, a node completed `commit`, `reveal` and `claim` on the new version. Check the transactions in the block explorer.
- [ ] `<network>_deployed.json` and the docs contain the new address.

## Commands for the checks

The `check-deployment` task does most of the checks in one command. It fails if a check fails. For the parameters, see [tasks/README.md](../tasks/README.md#check-deployment-task).

```bash
npx hardhat check-deployment --network mainnet --old Redistribution=<old address>
```

To do a check by hand, use the commands below.
The commands use `cast`, the command-line tool of Foundry.
Set the variables first:

```bash
RPC=https://rpc.gnosischain.com
MULTISIG=0xD5C070FEb5EA883063c183eDFF10BA6836cf9816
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

Check which contracts a Redistribution version uses:

```bash
cast call <redistribution> 'Stakes()(address)' --rpc-url $RPC
cast call <redistribution> 'PostageContract()(address)' --rpc-url $RPC
cast call <redistribution> 'OracleContract()(address)' --rpc-url $RPC
```
