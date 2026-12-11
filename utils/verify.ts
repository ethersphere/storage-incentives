import * as fs from 'fs';
import * as path from 'path';
import { ethers } from 'ethers';
import { HardhatRuntimeEnvironment } from 'hardhat/types';

// Verifies contracts from their hardhat-deploy deployment record (the exact solc input, compiler
// version and constructor arguments used at deploy time) on every explorer that has an API key:
//
// - Etherscan API V2: one endpoint and one key for every chain, selected with `chainid`.
// - Blockscout PRO API: one endpoint and one key for every chain, selected with `chain_id`.
//   gnosisscan.io is a Blockscout explorer, so this is the explorer for mainnet (Gnosis).
//
// Both speak the Etherscan-compatible `module=contract` API. @nomicfoundation/hardhat-verify only
// speaks Etherscan V2 from 2.0.14, which needs hardhat >= 2.24, so this calls the APIs directly.

type ExplorerResponse = { status: string; message: string; result: unknown };

interface Explorer {
  name: string;
  apiUrl: string;
  chainParam: string;
  keyEnv: string;
  // Blockscout REST API base, used to tell full and partial matches apart.
  restUrl?: string;
}

export const EXPLORERS: Explorer[] = [
  { name: 'Etherscan', apiUrl: 'https://api.etherscan.io/v2/api', chainParam: 'chainid', keyEnv: 'ETHERSCAN_API_KEY' },
  {
    name: 'Blockscout',
    apiUrl: 'https://api.blockscout.com/v2/api',
    chainParam: 'chain_id',
    keyEnv: 'BLOCKSCOUT_API_KEY',
    restUrl: 'https://api.blockscout.com',
  },
];

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function readJson(res: Response, explorer: Explorer): Promise<ExplorerResponse> {
  const text = await res.text();
  try {
    return JSON.parse(text) as ExplorerResponse;
  } catch {
    throw new Error(`${explorer.name} returned HTTP ${res.status}: ${text.slice(0, 200)}`);
  }
}

async function explorerGet(
  explorer: Explorer,
  chainId: number,
  apiKey: string,
  params: Record<string, string>
): Promise<ExplorerResponse> {
  const query = new URLSearchParams({ [explorer.chainParam]: String(chainId), ...params, apikey: apiKey });
  return readJson(await fetch(`${explorer.apiUrl}?${query}`), explorer);
}

// 'full' | 'partial' | 'none'. A partial match means the bytecode matches but the metadata hash
// at its end does not. Blockscout's Etherscan-compatible getsourcecode does not show partial
// matches, so for Blockscout this reads its REST API. Partial matches are sent again, so they
// can become a full match.
async function verificationState(
  explorer: Explorer,
  chainId: number,
  apiKey: string,
  address: string
): Promise<'full' | 'partial' | 'none'> {
  if (explorer.restUrl) {
    const url = `${explorer.restUrl}/${chainId}/api/v2/smart-contracts/${address}?apikey=${apiKey}`;
    const info = (await readJson(await fetch(url), explorer)) as unknown as Record<string, unknown>;
    if (!info.is_verified) return 'none';
    return info.is_fully_verified ? 'full' : 'partial';
  }
  const res = await explorerGet(explorer, chainId, apiKey, { module: 'contract', action: 'getsourcecode', address });
  const info = Array.isArray(res.result) ? (res.result[0] as Record<string, unknown>) : undefined;
  return info && info.SourceCode ? 'full' : 'none';
}

async function verifyOn(
  explorer: Explorer,
  hre: HardhatRuntimeEnvironment,
  name: string,
  chainId: number,
  apiKey: string
): Promise<boolean> {
  const deployment = await hre.deployments.get(name);
  const { address } = deployment;
  const label = `${name} (${address}) on ${explorer.name}`;
  if (!deployment.metadata || !deployment.solcInputHash) {
    console.log(`${label}: deployment has no compiler metadata (not deployed from this repo), skipping`);
    return false;
  }

  const state = await verificationState(explorer, chainId, apiKey, address);
  if (state === 'full') {
    console.log(`${label}: already verified`);
    return true;
  }

  const metadata = JSON.parse(deployment.metadata);
  const [sourceName, contractName] = Object.entries(metadata.settings.compilationTarget as Record<string, string>)[0];
  const solcInputPath = path.join(
    hre.config.paths.deployments,
    hre.network.name,
    'solcInputs',
    `${deployment.solcInputHash}.json`
  );
  const solcInput = fs.readFileSync(solcInputPath, 'utf8');

  const constructorAbi = deployment.abi.find((item) => item.type === 'constructor');
  const constructorArgs = constructorAbi
    ? ethers.utils.defaultAbiCoder.encode(constructorAbi.inputs, deployment.args ?? []).slice(2)
    : '';

  const body = new URLSearchParams({
    module: 'contract',
    action: 'verifysourcecode',
    contractaddress: address,
    sourceCode: solcInput,
    codeformat: 'solidity-standard-json-input',
    contractname: `${sourceName}:${contractName}`,
    compilerversion: `v${metadata.compiler.version}`,
    // Etherscan's parameter name has this spelling; Blockscout accepts both.
    constructorArguements: constructorArgs,
    constructorArguments: constructorArgs,
  });
  const query = new URLSearchParams({ [explorer.chainParam]: String(chainId), apikey: apiKey });
  const submit = await readJson(await fetch(`${explorer.apiUrl}?${query}`, { method: 'POST', body }), explorer);
  const submitResult = String(submit.result);
  if (submit.status !== '1') {
    if (/already verified/i.test(submitResult)) {
      console.log(`${label}: already verified${state === 'partial' ? ' (partial match)' : ''}`);
      return true;
    }
    console.log(`${label}: submission failed: ${submitResult}`);
    return false;
  }

  for (let i = 0; i < 30; i++) {
    await sleep(5000);
    const status = await explorerGet(explorer, chainId, apiKey, {
      module: 'contract',
      action: 'checkverifystatus',
      guid: submitResult,
    });
    const result = String(status.result);
    if (/pending/i.test(result)) continue;
    const ok = status.status === '1' || /already verified/i.test(result);
    console.log(`${label}: ${result}`);
    return ok;
  }
  console.log(`${label}: still pending after 150s, check the explorer later`);
  return false;
}

/**
 * Verifies one hardhat-deploy deployment (by name, e.g. 'Redistribution') on every explorer that
 * has an API key in .env (ETHERSCAN_API_KEY, BLOCKSCOUT_API_KEY). Contracts that are already
 * fully verified are skipped. Returns false if no explorer has a key or one explorer failed.
 */
const verify = async (hre: HardhatRuntimeEnvironment, name: string): Promise<boolean> => {
  const chainId = hre.network.config.chainId;
  if (!chainId) {
    console.log(`Network ${hre.network.name} has no chainId in hardhat.config.ts, skipping verification`);
    return false;
  }
  const explorers = EXPLORERS.filter((explorer) => process.env[explorer.keyEnv]);
  if (explorers.length === 0) {
    console.log(`No explorer API key set (${EXPLORERS.map((e) => e.keyEnv).join(', ')}), skipping verification`);
    return false;
  }

  let ok = true;
  for (const explorer of explorers) {
    try {
      if (!(await verifyOn(explorer, hre, name, chainId, process.env[explorer.keyEnv] as string))) ok = false;
    } catch (e) {
      console.log(`${name} on ${explorer.name}: ${e instanceof Error ? e.message : e}`);
      ok = false;
    }
  }
  return ok;
};

export const hasExplorerKey = (): boolean => EXPLORERS.some((explorer) => process.env[explorer.keyEnv]);

export default verify;
