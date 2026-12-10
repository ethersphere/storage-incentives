import * as fs from 'fs';
import * as path from 'path';
import { ethers } from 'ethers';
import { HardhatRuntimeEnvironment } from 'hardhat/types';

// Etherscan API V2: one endpoint and one API key for every chain, selected with `chainid`.
// @nomicfoundation/hardhat-verify only speaks V2 from 2.0.14, which needs hardhat >= 2.24,
// so this calls the API directly and verifies from the hardhat-deploy deployment record:
// the exact solc input, compiler version and constructor arguments used at deploy time.
export const ETHERSCAN_V2_API_URL = 'https://api.etherscan.io/v2/api';

type EtherscanResponse = { status: string; message: string; result: string };

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function etherscanGet(chainId: number, params: Record<string, string>): Promise<EtherscanResponse> {
  const query = new URLSearchParams({ chainid: String(chainId), ...params });
  const res = await fetch(`${ETHERSCAN_V2_API_URL}?${query}`);
  return (await res.json()) as EtherscanResponse;
}

async function isVerified(chainId: number, apiKey: string, address: string): Promise<boolean> {
  const res = await etherscanGet(chainId, { module: 'contract', action: 'getsourcecode', address, apikey: apiKey });
  const info = Array.isArray(res.result) ? res.result[0] : undefined;
  return Boolean(info && info.SourceCode);
}

/**
 * Verifies one hardhat-deploy deployment (by name, e.g. 'Redistribution') on the Etherscan
 * explorer of the current network. Does nothing if ETHERSCAN_API_KEY is not set or the
 * contract is already verified.
 */
const verify = async (hre: HardhatRuntimeEnvironment, name: string): Promise<boolean> => {
  const apiKey = process.env.ETHERSCAN_API_KEY;
  if (!apiKey) {
    console.log('ETHERSCAN_API_KEY is not set, skipping verification');
    return false;
  }
  const chainId = hre.network.config.chainId;
  if (!chainId) {
    console.log(`Network ${hre.network.name} has no chainId in hardhat.config.ts, skipping verification`);
    return false;
  }

  const deployment = await hre.deployments.get(name);
  const { address } = deployment;
  if (!deployment.metadata || !deployment.solcInputHash) {
    console.log(`${name}: deployment has no compiler metadata (not deployed from this repo), skipping`);
    return false;
  }

  if (await isVerified(chainId, apiKey, address)) {
    console.log(`${name} (${address}): already verified`);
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
    apikey: apiKey,
    module: 'contract',
    action: 'verifysourcecode',
    contractaddress: address,
    sourceCode: solcInput,
    codeformat: 'solidity-standard-json-input',
    contractname: `${sourceName}:${contractName}`,
    compilerversion: `v${metadata.compiler.version}`,
    // Etherscan's parameter name has this spelling.
    constructorArguements: constructorArgs,
  });
  const submitRes = await fetch(`${ETHERSCAN_V2_API_URL}?chainid=${chainId}`, { method: 'POST', body });
  const submit = (await submitRes.json()) as EtherscanResponse;
  if (submit.status !== '1') {
    if (/already verified/i.test(submit.result)) {
      console.log(`${name} (${address}): already verified`);
      return true;
    }
    console.log(`${name} (${address}): submission failed: ${submit.result}`);
    return false;
  }

  for (let i = 0; i < 30; i++) {
    await sleep(5000);
    const status = await etherscanGet(chainId, {
      module: 'contract',
      action: 'checkverifystatus',
      guid: submit.result,
      apikey: apiKey,
    });
    if (/pending/i.test(status.result)) continue;
    const ok = status.status === '1' || /already verified/i.test(status.result);
    console.log(`${name} (${address}): ${status.result}`);
    return ok;
  }
  console.log(`${name} (${address}): still pending after 150s, check the explorer later`);
  return false;
};

export default verify;
