// SPDX-License-Identifier: BSD-3-Clause
pragma solidity ^0.8.19;

import "@openzeppelin/contracts/utils/math/Math.sol";
import "@openzeppelin/contracts/utils/math/SafeCast.sol";

/// Split balances into 16-bit offsets and a sparse directory of occupied buckets.
/// Only distinct offsets in the same bucket need a local binary trie.
library Expiry {
    struct Index {
        uint96 chunks;
        uint160 value; // sum of chunks * normalised balance
        mapping(uint256 => Bucket) buckets;
        mapping(uint256 => uint256) bitmap;
        mapping(uint256 => Superbucket) groups;
    }

    // Present only for groups with two or more occupied buckets.
    struct Superbucket {
        uint96 chunks;
        uint160 value; // absolute, like Index.value
    }

    struct Bucket {
        uint24 root;
        uint96 chunks;
        uint112 value; // sum of chunks * offset
        mapping(uint24 => Node) nodes;
    }

    struct Node {
        uint24 left;
        uint24 right;
        uint96 chunks;
        uint112 value;
    }

    // The leading byte orders paths by length, so the first set bit at
    // each level leads to the smallest bucket even across large gaps.
    function _path(uint256 number) private pure returns (uint256) {
        uint256 length = Math.log256(number) + 1;
        return (length << (8 * length)) | number;
    }

    function _toggle(Index storage self, uint256 number, uint256 mask) private {
        for (uint256 id = _path(number); id != 0; id >>= 8) {
            uint256 word = self.bitmap[id >> 8];
            uint256 next = word ^ mask;
            self.bitmap[id >> 8] = next;
            if (word != 0 && next != 0) break;
            mask = 1 << ((id >> 8) & 255);
        }
    }

    function _lowest(uint256 word) private pure returns (uint256) {
        return Math.log2(word & (~word + 1));
    }

    function _first(Index storage self, uint256 from, uint256 to) private view returns (uint256) {
        // Most charges stay inside a single 256-bucket word.
        if (from >> 8 == to >> 8) {
            uint256 word = self.bitmap[_path(from) >> 8];
            return word == 0 ? to + 1 : (from & ~uint256(255)) | _lowest(word);
        }
        uint256 length = _lowest(self.bitmap[0]);
        uint256 id = length;
        for (uint256 i; i < length; ++i) id = (id << 8) | _lowest(self.bitmap[id]);
        return id ^ (length << (8 * length));
    }

    // Sixteen consecutive bucket bits always fit in the same directory word.
    function _members(Index storage self, uint256 number) private view returns (uint256) {
        return (self.bitmap[_path(number) >> 8] >> (number & 0xf0)) & 0xffff;
    }

    function _adjust(Index storage self, uint256 number, uint96 count, uint160 value, bool add, bool flipped) private {
        uint256 bit = 1 << (number & 0xf);
        uint256 others = _members(self, number) & ~bit;
        if (flipped) _toggle(self, number, bit << (number & 0xf0));
        if (others == 0) return;

        Superbucket storage group = self.groups[number >> 4];
        if (flipped && (others & (others - 1)) == 0) {
            if (!add) {
                delete self.groups[number >> 4];
                return;
            }
            // Promotion needs only the single sibling's header.
            uint256 sibling = (number & ~uint256(0xf)) | _lowest(others);
            Bucket storage b = self.buckets[sibling];
            group.chunks = b.chunks;
            group.value = uint160((sibling << 16) * b.chunks + b.value);
        }
        group.chunks = add ? group.chunks + count : group.chunks - count;
        group.value = add ? group.value + value : group.value - value;
    }

    function update(Index storage self, uint256 balance, uint256 size, bool add) internal {
        require(balance < 1 << 127, "Balance too large");
        uint96 count = SafeCast.toUint96(size);
        uint160 value = SafeCast.toUint160(size * balance);
        self.chunks = add ? self.chunks + count : self.chunks - count;
        self.value = add ? self.value + value : self.value - value;

        uint256 number = balance >> 16;
        Bucket storage b = self.buckets[number];
        bool empty = b.chunks == 0;
        uint24 key = uint24(uint16(balance)) * 2 + 1;
        if (empty || b.root == key) {
            b.chunks = add ? b.chunks + count : b.chunks - count;
            b.value = uint112(b.chunks) * uint16(balance);
            b.root = b.chunks == 0 ? 0 : key;
        } else {
            // Materialise the first leaf only when a second offset appears.
            if (b.root & 1 != 0) b.nodes[b.root] = Node(0, 0, b.chunks, b.value);
            _update(b, key, count, add);
        }
        _adjust(self, number, count, value, add, empty != (b.chunks == 0));
    }

    // Clear whole child buckets in one bitmap write. At a cut near the end
    // of the group, count survivors and subtract them from the stored total.
    function _drop(Index storage self, uint256 number, uint256 mask, uint256 target) private {
        uint256 base = number & ~uint256(0xf);
        uint256 distance = target - base;
        uint256 keep = (mask >> distance) << distance;
        uint256 gone = mask ^ keep;
        Superbucket memory total = self.groups[number >> 4];
        bool tail = keep == 0 || target - number >= 8;
        uint256 bits = tail ? keep : gone;
        uint96 count;
        uint160 value;
        while (bits != 0) {
            uint256 child = base | _lowest(bits);
            Bucket storage b = self.buckets[child];
            count += b.chunks;
            value += uint160((child << 16) * b.chunks + b.value);
            bits &= bits - 1;
        }
        if (tail) {
            count = total.chunks - count;
            value = total.value - value;
        }
        self.chunks -= count;
        self.value -= value;
        if (keep == 0 || (keep & (keep - 1)) == 0) delete self.groups[number >> 4];
        else self.groups[number >> 4] = Superbucket(total.chunks - count, total.value - value);
        _toggle(self, number, gone << (number & 0xf0));
    }

    function charge(Index storage self, uint256 from, uint256 to) internal returns (uint256) {
        if (from == to || self.chunks == 0) return 0;
        uint256 before = self.value - self.chunks * from;
        while (self.chunks != 0) {
            uint256 number = _first(self, from >> 16, to >> 16);
            if (number > to >> 16) break;
            if (number < to >> 16) {
                uint256 mask = _members(self, number);
                if ((mask & (mask - 1)) != 0) {
                    _drop(self, number, mask, to >> 16);
                    continue;
                }
            }
            Bucket storage b = self.buckets[number];
            uint96 count = b.chunks;
            uint112 value = b.value;
            if (number == to >> 16) _cut(b, uint16(to));
            else delete self.buckets[number];
            uint96 expired = count - b.chunks;
            if (expired == 0) break;
            uint160 spent = uint160((number << 16) * expired + (value - b.value));
            self.chunks -= expired;
            self.value -= spent;
            _adjust(self, number, expired, spent, false, b.chunks == 0);
            if (number == to >> 16) break;
        }
        return before - (self.value - self.chunks * to);
    }

    function _join(Bucket storage b, uint24 fork, uint24 left, uint24 right) private returns (uint24) {
        if (left == 0) return right;
        if (right == 0) return left;
        Node memory a = b.nodes[left];
        Node memory c = b.nodes[right];
        b.nodes[fork] = Node(left, right, a.chunks + c.chunks, a.value + c.value);
        return fork;
    }

    // Odd keys encode leaves. A fork is the midpoint of the smallest
    // power-of-two interval containing both children.
    function _update(Bucket storage b, uint24 key, uint96 size, bool add) private {
        uint24 id = b.root;
        uint24[16] memory path;
        uint256 n;
        while (id & 1 == 0 && (key ^ id) < 2 * (id & (~id + 1))) {
            path[n++] = id;
            id = key < id ? b.nodes[id].left : b.nodes[id].right;
        }
        if (id == key) {
            uint96 old = b.nodes[key].chunks;
            size = add ? old + size : old - size;
        } else assert(add);
        b.nodes[key] = Node(0, 0, size, uint112(size) * (key >> 1));
        if (id == key) {
            id = size == 0 ? 0 : key;
        } else {
            uint24 bit = uint24(1 << Math.log2(key ^ id));
            uint24 fork = (key & ~(bit - 1)) | bit;
            id = key < id ? _join(b, fork, key, id) : _join(b, fork, id, key);
        }
        _rebuild(b, path, n, key, id);
    }

    // Only the final bucket can need a partial cut. Right turns drop the left subtree.
    function _cut(Bucket storage b, uint16 offset) private {
        uint24 id = b.root;
        uint24[16] memory path;
        uint256 n;
        while (id & 1 == 0) {
            if (offset < id >> 1) {
                path[n++] = id;
                id = b.nodes[id].left;
            } else id = b.nodes[id].right;
        }
        if (id >> 1 <= offset) id = 0;
        if (id != b.root) _rebuild(b, path, n, 0, id);
    }

    function _rebuild(Bucket storage b, uint24[16] memory path, uint256 n, uint24 key, uint24 id) private {
        while (n != 0) {
            uint24 fork = path[--n];
            Node storage p = b.nodes[fork];
            id = key < fork ? _join(b, fork, id, p.right) : _join(b, fork, p.left, id);
        }
        b.root = id;
        b.chunks = b.nodes[id].chunks;
        b.value = b.nodes[id].value;
    }
}
