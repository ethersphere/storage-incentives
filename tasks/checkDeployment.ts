/**
 * Check Deployment Task - check the roles and the paused state of the contracts against
 * docs/DEPLOYMENT_CHECKLIST.md. Fails (non-zero exit) if any check fails.
 *
 * Usage:
 *   npx hardhat check-deployment --network mainnet
 *   npx hardhat check-deployment --network mainnet --old Redistribution=0x5069...d62d
 *   npx hardhat check-deployment --network mainnet --stage before --old Redistribution=0x5069...d62d
 *   npx hardhat check-deployment --network testnet --deployers 0xabc...,0xdef...
 *
 * The current versions come from <network>_deployed.json, the multisig from helper-hardhat-config.ts.
 * --stage after  (default): after the switch. Current versions unpaused and hold every role, old versions
 *                 paused and hold no role.
 * --stage before: after the deployment, before the switch. The new versions (the current versions of the
 *                 contracts named in --old) are paused and hold no role yet.
 * Rule 1 is checked in both stages: an old and a new version of a contract are never both unpaused.
 * --deployers: accounts that must hold no admin or pauser role on a current version. The deployer named
 *              account of the network is always added when one is configured.
 *
 * AccessControl here is not enumerable, so the task checks the expected holders only. It cannot list
 * other, unknown holders of a role.
 */

import { task } from 'hardhat/config';
import { ethers } from 'ethers';
import * as fs from 'fs';
import * as path from 'path';
import { networkConfig } from '../helper-hardhat-config';

type Name = 'PostageStamp' | 'StakeRegistry' | 'PriceOracle' | 'Redistribution';
const NAMES: Name[] = ['PostageStamp', 'StakeRegistry', 'PriceOracle', 'Redistribution'];

// Keys of <network>_deployed.json
const DEPLOYED_KEY: Record<Name, string> = {
  PostageStamp: 'postageStamp',
  StakeRegistry: 'staking',
  PriceOracle: 'priceOracle',
  Redistribution: 'redistribution',
};

const ADMIN = ethers.constants.HashZero;
const role = (name: string) => ethers.utils.keccak256(ethers.utils.toUtf8Bytes(name));

// The role table of docs/DEPLOYMENT_CHECKLIST.md, without the multisig rows.
// [contract that has the role, role name, contract that holds the role]
const ROLE_TABLE: [Name, string, Name][] = [
  ['PostageStamp', 'PRICE_ORACLE_ROLE', 'PriceOracle'],
  ['PostageStamp', 'REDISTRIBUTOR_ROLE', 'Redistribution'],
  ['StakeRegistry', 'REDISTRIBUTOR_ROLE', 'Redistribution'],
  ['PriceOracle', 'PRICE_UPDATER_ROLE', 'Redistribution'],
];

// [contract, getter, contract that the getter must return]
const LINKS: [Name, string, Name][] = [
  ['Redistribution', 'Stakes', 'StakeRegistry'],
  ['Redistribution', 'PostageContract', 'PostageStamp'],
  ['Redistribution', 'OracleContract', 'PriceOracle'],
  ['PriceOracle', 'postageStamp', 'PostageStamp'],
  ['StakeRegistry', 'OracleContract', 'PriceOracle'],
];

const ABI = [
  'function hasRole(bytes32,address) view returns (bool)',
  'function paused() view returns (bool)',
  'function isPaused() view returns (bool)',
  'function Stakes() view returns (address)',
  'function PostageContract() view returns (address)',
  'function OracleContract() view returns (address)',
  'function postageStamp() view returns (address)',
];

function parseOld(old?: string): Partial<Record<Name, string>> {
  const out: Partial<Record<Name, string>> = {};
  for (const pair of (old ?? '').split(',').filter(Boolean)) {
    const [name, address] = pair.split('=').map((s) => s.trim());
    if (!NAMES.includes(name as Name)) throw new Error(`--old: unknown contract '${name}', use one of ${NAMES}`);
    if (!ethers.utils.isAddress(address)) throw new Error(`--old: '${address}' is not an address`);
    out[name as Name] = ethers.utils.getAddress(address);
  }
  return out;
}

task('check-deployment', 'Check roles and paused state against docs/DEPLOYMENT_CHECKLIST.md')
  .addOptionalParam('stage', "'after' the switch (default) or 'before' the switch", 'after')
  .addOptionalParam('old', 'Old versions, comma separated Name=address (e.g. Redistribution=0x...)')
  .addOptionalParam('deployers', 'Comma separated accounts that must not be admin or pauser')
  .setAction(async (args: { stage: string; old?: string; deployers?: string }, hre) => {
    const network = hre.network.name;
    if (args.stage !== 'after' && args.stage !== 'before') throw new Error("--stage must be 'after' or 'before'");
    const before = args.stage === 'before';

    const file = path.join(process.cwd(), `${network}_deployed.json`);
    if (!fs.existsSync(file)) throw new Error(`${file} not found`);
    const deployed = JSON.parse(fs.readFileSync(file, 'utf8'));
    const cur = {} as Record<Name, string>;
    for (const n of NAMES) cur[n] = ethers.utils.getAddress(deployed.contracts[DEPLOYED_KEY[n]].address);

    const multisig = networkConfig[network]?.multisig;
    if (!multisig) throw new Error(`no multisig for network ${network} in helper-hardhat-config.ts`);

    const old = parseOld(args.old);
    if (before && Object.keys(old).length === 0) throw new Error('--stage before needs --old (which contracts change)');

    const deployers = new Set<string>(
      (args.deployers ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .map((a) => ethers.utils.getAddress(a))
    );
    const named = (await hre.getNamedAccounts()).deployer;
    if (named) deployers.add(ethers.utils.getAddress(named));

    const provider = hre.ethers.provider;
    const at = (a: string) => new ethers.Contract(a, ABI, provider);
    const isPaused = (n: Name, a: string): Promise<boolean> =>
      n === 'PriceOracle' ? at(a).isPaused() : at(a).paused();
    const has = (a: string, r: string, who: string): Promise<boolean> => at(a).hasRole(r, who);

    let failed = 0;
    const check = (ok: boolean, text: string) => {
      if (!ok) failed++;
      console.log(`${ok ? 'PASS' : 'FAIL'}  ${text}`);
    };
    const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

    console.log(`Network ${network}, stage '${args.stage}', block ${await provider.getBlockNumber()}`);
    console.log(`Multisig ${multisig}`);
    console.log(`Deployers ${[...deployers].join(', ') || '(none given)'}`);
    for (const n of NAMES) console.log(`${n.padEnd(15)} current ${cur[n]}${old[n] ? `  old ${old[n]}` : ''}`);
    console.log('');

    // Rule 1
    console.log('Rule 1: one unpaused version only');
    for (const n of Object.keys(old) as Name[]) {
      const [o, c] = [await isPaused(n, old[n]!), await isPaused(n, cur[n])];
      check(o || c, `${n}: old ${o ? 'paused' : 'UNPAUSED'}, new ${c ? 'paused' : 'UNPAUSED'}`);
    }
    if (Object.keys(old).length === 0) console.log('      (no --old given, nothing to compare)');

    // Paused state
    console.log('\nPaused state');
    for (const n of NAMES) {
      const p = await isPaused(n, cur[n]);
      const isNew = n in old;
      const want = before && isNew; // a new version stays paused until the switch
      check(p === want, `${n} ${short(cur[n])} is ${p ? 'paused' : 'unpaused'}${isNew ? ' (new)' : ''}`);
    }
    if (!before) {
      for (const n of Object.keys(old) as Name[]) {
        check(await isPaused(n, old[n]!), `${n} old ${short(old[n]!)} is paused`);
      }
    }

    // Admin
    console.log('\nAdmin');
    const code = await provider.getCode(multisig);
    check(code !== '0x', `multisig ${short(multisig)} is a contract (Safe), not a single key`);
    const ms = ethers.utils.getAddress(multisig);
    if (deployers.has(ms)) {
      check(false, `deployer ${short(ms)} is not the multisig address`);
      deployers.delete(ms);
    }
    for (const n of NAMES) {
      check(await has(cur[n], ADMIN, multisig), `multisig is admin of ${n}`);
      if (n === 'PostageStamp')
        check(await has(cur[n], role('PAUSER_ROLE'), multisig), 'multisig has PAUSER_ROLE on PostageStamp');
      for (const d of deployers) {
        check(!(await has(cur[n], ADMIN, d)), `deployer ${short(d)} is not admin of ${n}`);
        if (n === 'PostageStamp')
          check(
            !(await has(cur[n], role('PAUSER_ROLE'), d)),
            `deployer ${short(d)} has no PAUSER_ROLE on PostageStamp`
          );
      }
    }

    // Role table
    console.log('\nRoles');
    for (const [on, r, holder] of ROLE_TABLE) {
      // Before the switch the roles stay with the old holder; the new holder gets them in the switch.
      const target = cur[on];
      if (before && holder in old) {
        check(await has(target, role(r), old[holder]!), `${r} on ${on}: old ${holder} still holds it`);
        check(!(await has(target, role(r), cur[holder])), `${r} on ${on}: new ${holder} does not hold it yet`);
      } else {
        check(await has(target, role(r), cur[holder]), `${r} on ${on}: ${holder} ${short(cur[holder])} holds it`);
        if (old[holder])
          check(
            !(await has(target, role(r), old[holder]!)),
            `${r} on ${on}: old ${holder} ${short(old[holder]!)} does not hold it`
          );
      }
    }

    // Links
    console.log('\nLinks');
    for (const [n, getter, target] of LINKS) {
      const got = ethers.utils.getAddress(await at(cur[n])[getter]());
      check(
        got === cur[target],
        `${n}.${getter}() is ${target} ${short(cur[target])}${got === cur[target] ? '' : ` (got ${got})`}`
      );
    }

    console.log('');
    if (failed > 0) throw new Error(`${failed} check(s) failed`);
    console.log('All checks pass.');
  });
