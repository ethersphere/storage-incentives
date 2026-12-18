/**
 * Check Deployment Task - check the roles and the paused state of the contracts against
 * docs/DEPLOYMENT_CHECKLIST.md. Exits with a non-zero code if any check fails.
 *
 * Usage:
 *   npx hardhat check-deployment --network mainnet
 *   npx hardhat check-deployment --network mainnet --stage before --old Redistribution=0x5069...d62d
 *   npx hardhat check-deployment --network mainnet --old PostageStamp=0x...
 *
 * The current versions come from <network>_deployed.json, the multisig from helper-hardhat-config.ts.
 *
 * The task reads every RoleGranted and RoleRevoked event of the contracts, so it knows ALL holders of
 * every role, not only the expected ones. Every account that ever got a role that belongs to a
 * contract (e.g. REDISTRIBUTOR_ROLE -> Redistribution) is treated as a version of that contract.
 * This is how old versions are found without a list.
 *
 * The events must come from an RPC that serves eth_getLogs over the full block range. The task tries the
 * RPC of the network, then a public RPC, then the Etherscan API V2 (ETHERSCAN_API_KEY). --logs-rpc <url>
 * selects one RPC.
 *
 * --stage after  (default): the normal state, and the state after the switch. Only the current versions
 *                 hold roles and are unpaused, every other version is paused and holds no role.
 * --stage before: after the deployment, before the switch. The new versions (the contracts named in
 *                 --old) are paused and hold no role yet, the old versions still hold the roles.
 *                 Needs --old.
 * --old:          old versions, comma separated Name=address. Required for --stage before. With
 *                 --stage after it is only needed for a version the events cannot find: an old
 *                 PostageStamp or StakeRegistry (they hold no role on other contracts).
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
const id = (name: string) => ethers.utils.keccak256(ethers.utils.toUtf8Bytes(name));
const PAUSER = id('PAUSER_ROLE');
const ROLE_NAME: Record<string, string> = { [ADMIN]: 'DEFAULT_ADMIN_ROLE', [PAUSER]: 'PAUSER_ROLE' };
for (const r of ['PRICE_ORACLE_ROLE', 'REDISTRIBUTOR_ROLE', 'PRICE_UPDATER_ROLE']) ROLE_NAME[id(r)] = r;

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
  'event RoleGranted(bytes32 indexed role, address indexed account, address indexed sender)',
  'event RoleRevoked(bytes32 indexed role, address indexed account, address indexed sender)',
  'function hasRole(bytes32,address) view returns (bool)',
  'function paused() view returns (bool)',
  'function isPaused() view returns (bool)',
  'function Stakes() view returns (address)',
  'function PostageContract() view returns (address)',
  'function OracleContract() view returns (address)',
  'function postageStamp() view returns (address)',
];
const IFACE = new ethers.utils.Interface(ABI);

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

// Public RPCs that serve eth_getLogs over a long block range. They are used when the RPC of the network
// (often a private, pruned node) does not.
const LOGS_RPC: Record<string, string> = {
  mainnet: 'https://rpc.gnosischain.com',
};
const CHUNK = 50000; // block range of one eth_getLogs call when the RPC limits the range
const PARALLEL = 5;

type LogFilter = { address: string; topics: (string | string[])[] };
type LogSource = (filter: LogFilter) => Promise<ethers.providers.Log[]>;

// Find an RPC that can read the logs from `start` to `latest`: in one call, or in CHUNK sized calls.
async function logSource(
  candidates: [string, ethers.providers.Provider][],
  probe: LogFilter,
  start: number,
  latest: number
): Promise<LogSource | undefined> {
  for (const [label, provider] of candidates) {
    try {
      await provider.getLogs({ ...probe, fromBlock: 0, toBlock: latest });
      console.log(`Events    from ${label}`);
      return (filter) => provider.getLogs({ ...filter, fromBlock: 0, toBlock: latest });
    } catch {
      // range too large for this RPC: try chunks
    }
    try {
      await provider.getLogs({ ...probe, fromBlock: start, toBlock: Math.min(start + CHUNK - 1, latest) });
    } catch {
      continue;
    }
    console.log(`Events    from ${label}, in ranges of ${CHUNK} blocks from block ${start}`);
    return async (filter) => {
      const ranges: [number, number][] = [];
      for (let from = start; from <= latest; from += CHUNK) ranges.push([from, Math.min(from + CHUNK - 1, latest)]);
      const logs: ethers.providers.Log[] = [];
      for (let i = 0; i < ranges.length; i += PARALLEL) {
        const part = await Promise.all(
          ranges
            .slice(i, i + PARALLEL)
            .map(([from, to]) => provider.getLogs({ ...filter, fromBlock: from, toBlock: to }))
        );
        logs.push(...part.flat());
      }
      return logs;
    };
  }
  return undefined;
}

// The Etherscan API V2 (one key for every chain) also serves the logs of an address.
function etherscanSource(chainId: number, apiKey: string): LogSource {
  return async (filter) => {
    const logs: ethers.providers.Log[] = [];
    for (const topic0 of filter.topics[0] as string[]) {
      for (let page = 1; ; page++) {
        const query = new URLSearchParams({
          chainid: String(chainId),
          module: 'logs',
          action: 'getLogs',
          address: filter.address,
          fromBlock: '0',
          toBlock: 'latest',
          topic0,
          page: String(page),
          offset: '1000',
          apikey: apiKey,
        });
        await new Promise((r) => setTimeout(r, 400)); // a free key allows 3 calls per second
        let res = await (await fetch(`https://api.etherscan.io/v2/api?${query}`)).json();
        for (let retry = 0; retry < 5 && /rate limit/i.test(String(res.result)); retry++) {
          await new Promise((r) => setTimeout(r, 1200));
          res = await (await fetch(`https://api.etherscan.io/v2/api?${query}`)).json();
        }
        if (!Array.isArray(res.result)) throw new Error(`Etherscan logs API: ${res.result ?? res.message}`);
        for (const l of res.result) {
          logs.push({
            ...l,
            blockNumber: Number(l.blockNumber),
            logIndex: Number(l.logIndex === '0x' ? 0 : l.logIndex),
          });
        }
        if (res.result.length < 1000) break;
      }
    }
    return logs;
  };
}

// One contract's role history: who holds each role now, and who ever got it.
interface RoleState {
  now: Map<string, Set<string>>;
  ever: Map<string, Set<string>>;
}

const ROLE_TOPICS = [[IFACE.getEventTopic('RoleGranted'), IFACE.getEventTopic('RoleRevoked')]];

async function readRoles(source: LogSource, address: string): Promise<RoleState> {
  const logs = await source({ address, topics: ROLE_TOPICS });
  logs.sort((a, b) => a.blockNumber - b.blockNumber || a.logIndex - b.logIndex);
  const state: RoleState = { now: new Map(), ever: new Map() };
  const get = (m: Map<string, Set<string>>, r: string) => m.get(r) ?? m.set(r, new Set()).get(r)!;
  for (const log of logs) {
    const ev = IFACE.parseLog(log);
    const account = ethers.utils.getAddress(ev.args.account);
    if (ev.name === 'RoleGranted') {
      get(state.now, ev.args.role).add(account);
      get(state.ever, ev.args.role).add(account);
    } else {
      get(state.now, ev.args.role).delete(account);
    }
  }
  return state;
}

task('check-deployment', 'Check roles and paused state against docs/DEPLOYMENT_CHECKLIST.md')
  .addOptionalParam('stage', "'after' the switch (default) or 'before' the switch", 'after')
  .addOptionalParam('old', 'Old versions, comma separated Name=address (e.g. Redistribution=0x...)')
  .addOptionalParam('logsRpc', 'RPC URL for the role events (default: the network RPC, then a public RPC)')
  .setAction(async (args: { stage: string; old?: string; logsRpc?: string }, hre) => {
    const network = hre.network.name;
    if (args.stage !== 'after' && args.stage !== 'before') throw new Error("--stage must be 'after' or 'before'");
    const before = args.stage === 'before';

    const file = path.join(process.cwd(), `${network}_deployed.json`);
    if (!fs.existsSync(file)) throw new Error(`${file} not found`);
    const deployed = JSON.parse(fs.readFileSync(file, 'utf8'));
    const cur = {} as Record<Name, string>;
    for (const n of NAMES) cur[n] = ethers.utils.getAddress(deployed.contracts[DEPLOYED_KEY[n]].address);
    // An old version that holds a role on a current contract points to that contract, so it is not older.
    const start = Math.min(...NAMES.map((n) => Number(deployed.contracts[DEPLOYED_KEY[n]].block) || 0));

    const configured = networkConfig[network]?.multisig;
    if (!configured) throw new Error(`no multisig for network ${network} in helper-hardhat-config.ts`);
    const multisig = ethers.utils.getAddress(configured);

    const old = parseOld(args.old);
    if (before && Object.keys(old).length === 0) throw new Error('--stage before needs --old (which contracts change)');
    for (const n of Object.keys(old) as Name[]) {
      if (old[n] === cur[n]) throw new Error(`--old ${n} is the current version in ${network}_deployed.json`);
    }

    const provider = hre.ethers.provider;
    const latest = await provider.getBlockNumber();
    const at = (a: string) => new ethers.Contract(a, ABI, provider);
    const has = (a: string, r: string, who: string): Promise<boolean> => at(a).hasRole(r, who);
    const isPaused = async (n: Name, a: string): Promise<boolean | undefined> => {
      try {
        return n === 'PriceOracle' ? await at(a).isPaused() : await at(a).paused();
      } catch {
        return undefined; // not a contract of this type
      }
    };

    // Failed checks for each rule of the checklist. Index 0 is for the other checks.
    const fails = [0, 0, 0, 0];
    let failed = 0;
    const check = (ok: boolean, text: string, rule = 0) => {
      if (!ok) {
        failed++;
        fails[rule]++;
      }
      console.log(`${ok ? 'PASS' : 'FAIL'}  ${text}`);
    };
    const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
    const roleName = (r: string) => ROLE_NAME[r] ?? `unknown role ${r}`;

    console.log(`Network ${network}, stage '${args.stage}', block ${latest}`);
    console.log(`Multisig ${multisig}`);
    for (const n of NAMES) console.log(`${n.padEnd(15)} current ${cur[n]}${old[n] ? `  old ${old[n]}` : ''}`);

    // Role history of the current versions. Every account that ever got a role that belongs to a
    // contract is a version of that contract.
    const candidates: [string, ethers.providers.Provider][] = args.logsRpc
      ? [['--logs-rpc', new ethers.providers.JsonRpcProvider(args.logsRpc)]]
      : [[`the ${network} RPC`, provider]];
    if (!args.logsRpc && LOGS_RPC[network]) {
      candidates.push([LOGS_RPC[network], new ethers.providers.JsonRpcProvider(LOGS_RPC[network])]);
    }
    let source = await logSource(candidates, { address: cur.PostageStamp, topics: ROLE_TOPICS }, start, latest);
    if (!source && !args.logsRpc && process.env.ETHERSCAN_API_KEY) {
      console.log('Events    from the Etherscan API');
      source = etherscanSource((await provider.getNetwork()).chainId, process.env.ETHERSCAN_API_KEY);
    }
    if (!source) {
      throw new Error(
        'cannot read the role events over the full block range: pass an archive RPC with --logs-rpc <url>, or set ETHERSCAN_API_KEY'
      );
    }
    const readSource = source;
    const roles = {} as Record<Name, RoleState>;
    for (const n of NAMES) roles[n] = await readRoles(readSource, cur[n]);
    const versions = {} as Record<Name, Set<string>>;
    for (const n of NAMES) versions[n] = new Set([cur[n], ...(old[n] ? [old[n]!] : [])]);
    for (const [on, r, holder] of ROLE_TABLE) {
      for (const a of roles[on].ever.get(id(r)) ?? []) versions[holder].add(a);
    }

    // Rule 1 and paused state
    console.log('\nRule 1: one unpaused version only');
    const stale: [Name, string][] = [];
    for (const n of NAMES) {
      const unpaused: string[] = [];
      for (const a of versions[n]) {
        const p = await isPaused(n, a);
        const label = a === cur[n] ? (n in old ? 'new' : 'current') : a === old[n] ? 'old' : 'older';
        if (a !== cur[n]) stale.push([n, a]);
        if (p === false) unpaused.push(a);
        if (p === undefined) {
          console.log(`      ${n} ${a} (${label}) has no paused state: not a ${n} contract`);
        } else if (a === cur[n]) {
          const want = before && n in old; // a new version stays paused until the switch
          check(p === want, `${n} ${a} (${label}) is ${p ? 'paused' : 'unpaused'}`);
        } else if (before && a === old[n]) {
          console.log(`      ${n} ${a} (${label}) is ${p ? 'paused' : 'unpaused'}`);
        } else {
          check(p, `${n} ${a} (${label}) is ${p ? 'paused' : 'UNPAUSED'}`);
        }
      }
      check(unpaused.length <= 1, `${n}: ${unpaused.length} of ${versions[n].size} known version(s) unpaused`, 1);
    }

    // Admin and pauser: the multisig, and nobody else, on every version
    console.log('\nAdmin');
    const code = await provider.getCode(multisig);
    if (code !== '0x') check(true, `multisig ${short(multisig)} is a contract (Safe)`);
    else if (network === 'mainnet') check(false, `multisig ${short(multisig)} is a single key, not a contract (Safe)`);
    else console.log(`WARN  multisig ${short(multisig)} is a single key, not a contract (Safe)`);

    const adminRoles = (n: Name) => (n === 'PostageStamp' ? [ADMIN, PAUSER] : [ADMIN]);
    const failedBeforeAdmin = failed;
    for (const n of NAMES) {
      for (const r of adminRoles(n)) {
        check(await has(cur[n], r, multisig), `multisig has ${roleName(r)} on ${n}`, 2);
        for (const a of roles[n].now.get(r) ?? []) {
          if (a !== multisig && (await has(cur[n], r, a))) check(false, `${a} has ${roleName(r)} on ${n}`, 2);
        }
      }
    }
    if (failed === failedBeforeAdmin)
      console.log('      no other account is an admin or a pauser on a current version');

    // Old versions: only the multisig can be an admin or a pauser. Another role on an old version
    // (e.g. an old Redistribution on an old PriceOracle) has no effect on the current versions.
    console.log('\nOld versions');
    const failedBeforeOld = failed;
    for (const [n, a] of stale) {
      if ((await isPaused(n, a)) === undefined) continue;
      const state = await readRoles(readSource, a);
      for (const [r, holders] of state.now) {
        for (const h of holders) {
          if (h === multisig || !(await has(a, r, h))) continue;
          if (r === ADMIN || r === PAUSER) check(false, `${h} has ${roleName(r)} on old ${n} ${short(a)}`, 2);
          else console.log(`INFO  ${h} has ${roleName(r)} on old ${n} ${short(a)}`);
        }
      }
    }
    if (failed === failedBeforeOld) console.log('      only the multisig is an admin or a pauser on an old version');

    // Role table: the expected holder holds the role, and nobody else does
    console.log('\nRoles');
    for (const [on, r, holder] of ROLE_TABLE) {
      // Before the switch, a role on a contract that stays is still with the old holder.
      const expected = before && holder in old && !(on in old) ? old[holder]! : cur[holder];
      const which = expected === cur[holder] ? holder : `old ${holder}`;
      const holds = await has(cur[on], id(r), expected);
      check(holds, `${r} on ${on}: ${which} ${short(expected)} holds it`, 3);
      if (holds && !roles[on].now.get(id(r))?.has(expected)) {
        check(
          false,
          `the events of ${on} do not show this grant: the event data is not complete, use another --logs-rpc`
        );
      }
      for (const a of roles[on].now.get(id(r)) ?? []) {
        if (a !== expected && (await has(cur[on], id(r), a))) check(false, `${r} on ${on}: ${a} also holds it`, 3);
      }
    }
    for (const n of NAMES) {
      const known = new Set([...adminRoles(n), ...ROLE_TABLE.filter(([on]) => on === n).map(([, r]) => id(r))]);
      for (const [r, holders] of roles[n].now) {
        if (!known.has(r) && holders.size > 0) check(false, `${roleName(r)} on ${n} has holders: ${[...holders]}`, 3);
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

    const result = (n: number) => (n === 0 ? 'PASS' : `FAIL (${n})`);
    console.log('\nSummary');
    console.log(`Rule 1  one unpaused version of each contract       ${result(fails[1])}`);
    console.log(`Rule 2  only the multisig is an admin, no deployer   ${result(fails[2])}`);
    console.log(`Rule 3  no old version has a role on a current one   ${result(fails[3])}`);
    console.log(`Other   paused state, multisig, links                ${result(fails[0])}`);
    console.log('');
    if (failed > 0) {
      console.log(`${failed} check(s) failed.`);
      process.exitCode = 1;
    } else {
      console.log('All checks pass.');
    }
  });
