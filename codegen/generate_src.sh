#!/usr/bin/env bash

# Copyright 2022 The Swarm Authors. All rights reserved.
# Use of this source code is governed by a BSD-style
# license that can be found in the LICENSE file.

# This script generates Golang constants or .env key-pairs related to smart contracts.
#
# Targets:
#   go      writes <dir>/abi_<network>.go, the latest constants for one network (package abi).
#   go-tag  writes <dir>/abi_main/abi_<tag>.go for mainnet tags or <dir>/abi_test/abi_<tag>.go
#           for rc (testnet) tags. Constant names carry the tag (e.g. PostageStampABIv0_9_4).
#   env     writes <dir>/.abi_<network>.env with the contract bytecodes.

readonly TAG=${1}
readonly TAG_ELEMENTS=(${1//-/ })
readonly TARGET_SUFFIX="${2}"
readonly TARGET_DIR="${3}"


readonly VERSION="${TAG_ELEMENTS[0]}"
! [[ "${VERSION}" =~ ^v[0-9]+.[0-9]+.[0-9]+$ ]] && printf "malformed version: %s\n" "${VERSION}" && exit 1

readonly REVISION="${TAG_ELEMENTS[1]}"
[[ -n "${REVISION}" ]] && ! [[ "${REVISION}" =~ ^rc[0-9]+$ ]] && printf "malformed revision: %s\n" "${REVISION}" && exit 1
[[ "${REVISION}" =~ ^rc[0-9]{1,}$ ]] && readonly NETWORK="testnet" || readonly NETWORK="mainnet"
readonly NETWORK_TITLE="$(tr '[:lower:]' '[:upper:]' <<< "${NETWORK:0:1}")${NETWORK:1}"
[[ "${NETWORK}" == "testnet" ]] && readonly TAG_PACKAGE="abi_test" || readonly TAG_PACKAGE="abi_main"
# v0.9.4 -> v0_9_4, v0.9.3-rc5 -> v0_9_3_rc5
readonly TAG_IDENT="${TAG//[.-]/_}"

readonly DEPLOYED_ARTIFACTS="${NETWORK}_deployed.json"
[[ ! -f "${DEPLOYED_ARTIFACTS}" ]] && printf "file %s does not exist\n" "${DEPLOYED_ARTIFACTS}" && exit 1


readonly CHAIN_ID="$(jq '.chainId | select( . != null )' "${DEPLOYED_ARTIFACTS}")"
[[ -z "${CHAIN_ID}" ]] && printf "chain id number is empty\n" && exit 1

readonly NETWORK_ID="$(jq '.swarmNetworkId | select( . != null )' "${DEPLOYED_ARTIFACTS}")"
[[ -z "${NETWORK_ID}" ]] && printf "network id number is empty\n" && exit 1

readonly BZZ_TOKEN_BLOCK_NUMBER="$(jq '.contracts.bzzToken.block | select( . != null )' "${DEPLOYED_ARTIFACTS}")"
[[ -z "${BZZ_TOKEN_BLOCK_NUMBER}" ]] && printf "bzz token block number is empty\n" && exit 1
readonly BZZ_TOKEN_ADDRESS="$(jq -r '.contracts.bzzToken.address | select( . != null )' "${DEPLOYED_ARTIFACTS}")"
[[ -z "${BZZ_TOKEN_ADDRESS}" ]] && printf "bzz token address is empty\n" && exit 1
readonly BZZ_TOKEN_BYTECODE="$(jq -r '.contracts.bzzToken.bytecode | select( . != null )' "${DEPLOYED_ARTIFACTS}")"
[[ -z "${BZZ_TOKEN_BYTECODE}" ]] && printf "bzz token bytecode is empty\n" && exit 1
readonly BZZ_TOKEN_ABI="$(jq '.contracts.bzzToken.abi | select( . != null )' "${DEPLOYED_ARTIFACTS}")"
[[ -z "${BZZ_TOKEN_ABI}" ]] && printf "bzz token abi is empty\n" && exit 1

readonly STAKING_BLOCK_NUMBER="$(jq '.contracts.staking.block | select( . != null )' "${DEPLOYED_ARTIFACTS}")"
[[ -z "${STAKING_BLOCK_NUMBER}" ]] && printf "staking block number is empty\n" && exit 1
readonly STAKING_ADDRESS="$(jq -r '.contracts.staking.address | select( . != null )' "${DEPLOYED_ARTIFACTS}")"
[[ -z "${STAKING_ADDRESS}" ]] && printf "staking address is empty\n" && exit 1
readonly STAKING_BYTECODE="$(jq -r '.contracts.staking.bytecode | select( . != null )' "${DEPLOYED_ARTIFACTS}")"
[[ -z "${STAKING_BYTECODE}" ]] && printf "staking bytecode is empty\n" && exit 1
readonly STAKING_ABI="$(jq '.contracts.staking.abi | select( . != null )' "${DEPLOYED_ARTIFACTS}")"
[[ -z "${STAKING_ABI}" ]] && printf "staking abi is empty\n" && exit 1

readonly POSTAGE_BLOCK_NUMBER="$(jq '.contracts.postageStamp.block | select( . != null )' "${DEPLOYED_ARTIFACTS}")"
[[ -z "${POSTAGE_BLOCK_NUMBER}" ]] && printf "postage stamp block number is empty\n" && exit 1
readonly POSTAGE_STAMP_ADDRESS="$(jq -r '.contracts.postageStamp.address | select( . != null )' "${DEPLOYED_ARTIFACTS}")"
[[ -z "${POSTAGE_STAMP_ADDRESS}" ]] && printf "postage stamp address is empty\n" && exit 1
readonly POSTAGE_STAMP_BYTECODE="$(jq -r '.contracts.postageStamp.bytecode | select( . != null )' "${DEPLOYED_ARTIFACTS}")"
[[ -z "${POSTAGE_STAMP_BYTECODE}" ]] && printf "postage stamp bytecode is empty\n" && exit 1
readonly POSTAGE_STAMP_ABI="$(jq '.contracts.postageStamp.abi | select( . != null )' "${DEPLOYED_ARTIFACTS}")"
[[ -z "${POSTAGE_STAMP_ABI}" ]] && printf "postage stamp abi is empty\n" && exit 1

readonly PRICE_ORACLE_BLOCK_NUMBER="$(jq '.contracts.priceOracle.block | select( . != null )' "${DEPLOYED_ARTIFACTS}")"
[[ -z "${PRICE_ORACLE_BLOCK_NUMBER}" ]] && printf "price oracle block number is empty\n" && exit 1
readonly PRICE_ORACLE_ADDRESS="$(jq -r '.contracts.priceOracle.address | select( . != null )' "${DEPLOYED_ARTIFACTS}")"
[[ -z "${PRICE_ORACLE_ADDRESS}" ]] && printf "price oracle address is empty\n" && exit 1
readonly PRICE_ORACLE_BYTECODE="$(jq -r '.contracts.priceOracle.bytecode | select( . != null )' "${DEPLOYED_ARTIFACTS}")"
[[ -z "${PRICE_ORACLE_BYTECODE}" ]] && printf "price oracle bytecode is empty\n" && exit 1
readonly PRICE_ORACLE_ABI="$(jq '.contracts.priceOracle.abi | select( . != null )' "${DEPLOYED_ARTIFACTS}")"
[[ -z "${PRICE_ORACLE_ABI}" ]] && printf "price oracle abi is empty\n" && exit 1

readonly REDISTRIBUTION_BLOCK_NUMBER="$(jq '.contracts.redistribution.block | select( . != null )' "${DEPLOYED_ARTIFACTS}")"
[[ -z "${REDISTRIBUTION_BLOCK_NUMBER}" ]] && printf "redistribution block number is empty\n" && exit 1
readonly REDISTRIBUTION_ADDRESS="$(jq -r '.contracts.redistribution.address | select( . != null )' "${DEPLOYED_ARTIFACTS}")"
[[ -z "${REDISTRIBUTION_ADDRESS}" ]] && printf "redistribution address is empty\n" && exit 1
readonly REDISTRIBUTION_BYTECODE="$(jq -r '.contracts.redistribution.bytecode | select( . != null )' "${DEPLOYED_ARTIFACTS}")"
[[ -z "${REDISTRIBUTION_BYTECODE}" ]] && printf "redistribution bytecode is empty\n" && exit 1
readonly REDISTRIBUTION_ABI="$(jq '.contracts.redistribution.abi | select( . != null )' "${DEPLOYED_ARTIFACTS}")"
[[ -z "${REDISTRIBUTION_ABI}" ]] && printf "redistribution abi is empty\n" && exit 1

function write_go_file() {
  cat << EOF > "${1}"
// Copyright $(date +"%Y") The Swarm Authors. All rights reserved.
// Use of this source code is governed by a BSD-style
// license that can be found in the LICENSE file.

// Code generated by codegen/generate_src.sh for tag: ${2}; DO NOT EDIT.
package abi

const (
	${NETWORK_TITLE}ChainID   = ${CHAIN_ID}
	${NETWORK_TITLE}NetworkID = ${NETWORK_ID}
)

const (
	${NETWORK_TITLE}BzzTokenBlockNumber = ${BZZ_TOKEN_BLOCK_NUMBER}
	${NETWORK_TITLE}BzzTokenAddress     = "${BZZ_TOKEN_ADDRESS}"
	${NETWORK_TITLE}BzzTokenBin         = "${BZZ_TOKEN_BYTECODE}"
	${NETWORK_TITLE}BzzTokenABI         = \`${BZZ_TOKEN_ABI}\`
)

const (
	${NETWORK_TITLE}StakingBlockNumber = ${STAKING_BLOCK_NUMBER}
	${NETWORK_TITLE}StakingAddress     = "${STAKING_ADDRESS}"
	${NETWORK_TITLE}StakingBin         = "${STAKING_BYTECODE}"
	${NETWORK_TITLE}StakingABI         = \`${STAKING_ABI}\`
)

const (
	${NETWORK_TITLE}PostageStampBlockNumber  = ${POSTAGE_BLOCK_NUMBER}
	${NETWORK_TITLE}PostageStampBin          = "${POSTAGE_STAMP_BYTECODE}"
	${NETWORK_TITLE}PostageStampAddress      = "${POSTAGE_STAMP_ADDRESS}"
	${NETWORK_TITLE}PostageStampABI          = \`${POSTAGE_STAMP_ABI}\`
)

const (
	${NETWORK_TITLE}PriceOracleBlockNumber = ${PRICE_ORACLE_BLOCK_NUMBER}
	${NETWORK_TITLE}PriceOracleBin         = "${PRICE_ORACLE_BYTECODE}"
	${NETWORK_TITLE}PriceOracleAddress     = "${PRICE_ORACLE_ADDRESS}"
	${NETWORK_TITLE}PriceOracleABI         = \`${PRICE_ORACLE_ABI}\`
)

const (
	${NETWORK_TITLE}RedistributionBlockNumber = ${REDISTRIBUTION_BLOCK_NUMBER}
	${NETWORK_TITLE}RedistributionBin         = "${REDISTRIBUTION_BYTECODE}"
	${NETWORK_TITLE}RedistributionAddress     = "${REDISTRIBUTION_ADDRESS}"
	${NETWORK_TITLE}RedistributionABI         = \`${REDISTRIBUTION_ABI}\`
)
EOF
}

function write_go_tag_file() {
  local v="${TAG_IDENT}"
  cat << EOF > "${1}"
// Copyright $(date +"%Y") The Swarm Authors. All rights reserved.
// Use of this source code is governed by a BSD-style
// license that can be found in the LICENSE file.

// Code generated by codegen/generate_src.sh for tag: ${2}; DO NOT EDIT.
package ${TAG_PACKAGE}

const (
	ChainID${v}   = ${CHAIN_ID}
	NetworkID${v} = ${NETWORK_ID}
)

const (
	BzzTokenBlockNumber${v} = ${BZZ_TOKEN_BLOCK_NUMBER}
	BzzTokenAddress${v}     = "${BZZ_TOKEN_ADDRESS}"
	BzzTokenBin${v}         = "${BZZ_TOKEN_BYTECODE}"
	BzzTokenABI${v}         = \`${BZZ_TOKEN_ABI}\`
)

const (
	StakingBlockNumber${v} = ${STAKING_BLOCK_NUMBER}
	StakingAddress${v}     = "${STAKING_ADDRESS}"
	StakingBin${v}         = "${STAKING_BYTECODE}"
	StakingABI${v}         = \`${STAKING_ABI}\`
)

const (
	PostageStampBlockNumber${v}  = ${POSTAGE_BLOCK_NUMBER}
	PostageStampBin${v}          = "${POSTAGE_STAMP_BYTECODE}"
	PostageStampAddress${v}      = "${POSTAGE_STAMP_ADDRESS}"
	PostageStampABI${v}          = \`${POSTAGE_STAMP_ABI}\`
)

const (
	PriceOracleBlockNumber${v} = ${PRICE_ORACLE_BLOCK_NUMBER}
	PriceOracleBin${v}         = "${PRICE_ORACLE_BYTECODE}"
	PriceOracleAddress${v}     = "${PRICE_ORACLE_ADDRESS}"
	PriceOracleABI${v}         = \`${PRICE_ORACLE_ABI}\`
)

const (
	RedistributionBlockNumber${v} = ${REDISTRIBUTION_BLOCK_NUMBER}
	RedistributionBin${v}         = "${REDISTRIBUTION_BYTECODE}"
	RedistributionAddress${v}     = "${REDISTRIBUTION_ADDRESS}"
	RedistributionABI${v}         = \`${REDISTRIBUTION_ABI}\`
)
EOF
}

function write_env_file() {
  cat << EOF > "${1}"
# Code generated by codegen/generate_src.sh for tag: ${2}; DO NOT EDIT.

STAKING_BYTECODE=${STAKING_BYTECODE}
POSTAGE_STAMP_BYTECODE=${POSTAGE_STAMP_BYTECODE}
INCENTIVES_PRICE_ORACLE_BYTECODE=${PRICE_ORACLE_BYTECODE}
REDISTRIBUTION_BYTECODE=${REDISTRIBUTION_BYTECODE}
EOF
}

case "${TARGET_SUFFIX}" in
  go)
    TARGET="${TARGET_DIR}/abi_${NETWORK}.${TARGET_SUFFIX}"
    write_go_file "${TARGET}" "${TAG}"
    gofmt -w "${TARGET}"
    ;;
  go-tag)
    mkdir -p "${TARGET_DIR}/${TAG_PACKAGE}"
    TARGET="${TARGET_DIR}/${TAG_PACKAGE}/abi_${TAG}.go"
    write_go_tag_file "${TARGET}" "${TAG}"
    gofmt -w "${TARGET}"
    ;;
  env)
    TARGET="${TARGET_DIR}/.abi_${NETWORK}.${TARGET_SUFFIX}"
    write_env_file "${TARGET}" "${TAG}"
    ;;
  *)
    printf "unknown target suffix: %s\n" "${TARGET_SUFFIX}" && exit 1
    ;;
esac

exit $?
