// SPDX-License-Identifier: BSD-3-Clause
pragma solidity ^0.8.19;

import "@openzeppelin/contracts/utils/math/Math.sol";
import "@openzeppelin/contracts/utils/math/SafeCast.sol";

/// A compressed binary trie of normalised balances. Each subtree stores
/// the two sums needed to value all its batches at any outpayment.
/// Leaves are odd (2 * balance + 1). A fork is the midpoint of the
/// smallest power-of-two interval containing its children.
library Expiry {
    struct Node {
        uint128 left;
        uint128 right;
        uint96 chunks;
        uint160 value; // sum of chunks * normalised balance
    }

    struct Index {
        uint128 root;
        uint128 earliest; // lower bound until the next charge
        mapping(uint128 => Node) nodes;
    }

    function chunks(Index storage self) internal view returns (uint256) {
        return self.nodes[self.root].chunks;
    }

    function _join(Index storage self, uint128 fork, uint128 left, uint128 right) private returns (uint128) {
        if (left == 0) return right;
        if (right == 0) return left;
        Node storage a = self.nodes[left];
        Node storage b = self.nodes[right];
        self.nodes[fork] = Node(left, right, a.chunks + b.chunks, a.value + b.value);
        return fork;
    }

    /// Move one batch into or out of its leaf. Only forks on its path change.
    function update(Index storage self, uint256 balance, uint256 size, bool add) internal {
        require(balance < 1 << 127, "Balance too large");
        if (add && (self.root == 0 || balance < self.earliest)) self.earliest = uint128(balance);
        uint128 key = uint128(2 * balance + 1);
        uint128 id = self.root;
        uint128[127] memory path;
        uint256 n;
        while (id != 0 && id & 1 == 0) {
            // The lowest set bit of the midpoint is the half-width.
            if ((key ^ id) >= 2 * uint256(id & (~id + 1))) break;
            path[n++] = id;
            id = key < id ? self.nodes[id].left : self.nodes[id].right;
        }

        if (id == key) {
            uint256 old = self.nodes[key].chunks;
            size = add ? old + size : old - size;
        } else {
            assert(add);
        }
        self.nodes[key] = Node(0, 0, SafeCast.toUint96(size), SafeCast.toUint160(size * balance));
        if (id == 0 || id == key) {
            id = size == 0 ? 0 : key;
        } else {
            uint128 bit = uint128(1 << Math.log2(key ^ id));
            uint128 fork = (key & ~(bit - 1)) | bit;
            id = key < id ? _join(self, fork, key, id) : _join(self, fork, id, key);
        }

        while (n != 0) {
            uint128 fork = path[--n];
            Node storage p = self.nodes[fork];
            id = key < fork ? _join(self, fork, id, p.right) : _join(self, fork, p.left, id);
        }
        self.root = id;
    }

    /// Drop the expired prefix in one descent. Each right turn discards
    /// an entire left subtree. Only left turns need rebuilding.
    function charge(Index storage self, uint256 from, uint256 to) internal returns (uint256) {
        uint128 id = self.root;
        if (id == 0 || from == to) return 0;
        if (to < self.earliest) return self.nodes[id].chunks * (to - from);
        uint256 before = self.nodes[id].value - self.nodes[id].chunks * from;
        uint128[127] memory path;
        uint256 n;
        while (id & 1 == 0) {
            if (to < id >> 1) {
                path[n++] = id;
                id = self.nodes[id].left;
            } else {
                id = self.nodes[id].right;
            }
        }
        if (id >> 1 <= to) id = 0;
        while (n != 0) {
            uint128 fork = path[--n];
            id = _join(self, fork, id, self.nodes[fork].right);
        }
        self.root = id;
        uint256 afterCharge = self.nodes[id].value - self.nodes[id].chunks * to;
        while (id != 0 && id & 1 == 0) id = self.nodes[id].left;
        self.earliest = id >> 1;
        return before - afterCharge;
    }
}
