# SXoniX (1994) · REA Port & Evidence Dossier

## 1. Provenance and Artifact Evidence

* **Source Directory**: `/Volumes/beer-ssd/alex/work/my_projects/sxonix-ai/raw`
* **Evidence ID**: `ev_1f6ac22a94c87bff7874b83465fe2349ae5121201de731b4bf427523de086396`
* **Artifact Snapshot SHA-256**: `5b29aed2581d473448a721609e457ada4ddc2f89d53fef453fca2d2cd480d9c8`
* **Provider**: `rea-artifact-graph` (REA safe artifact graph provider v1)

### Inventoried Binary Elements
1. **`SXONIX.EXE`** (36,000 bytes)
   * SHA-256 (head 64B): `934a34e919e443d1fc355fa7db9859d1271adebc4123a78d39cab0d13669600e`
   * Format: MS-DOS 16-bit MZ executable.
   * Compression: Packed with **PKLite v1.12** (mode Extra/Large).
   * Decompression Payload: 71,740 bytes uncompressed Borland C++ (1991) binary.
   * Graphics Mode: VGA Mode 13h (`320x200` 256 colors) initialized via `INT 10h` (`AH=00h, AL=13h`).
   * Decryption Routine: In-place bitwise XOR using mask `0x55` observed at byte offsets `0x762F` (palette) and `0x767D` (frame buffer).
2. **`SXONIX.PIC`** (841,984 bytes)
   * SHA-256 (head 64B): `91aee6c8698e64cb40c77bff2e1817e6ed546d2d113f965e459eaa033700e97d`
   * Structure: Exactly 13 headerless sequential blocks ($13 \times 64{,}768 = 841{,}984$ bytes).
   * Each Block: 768 bytes VGA DAC palette (6-bit components, $0\dots63$) followed by 64,000 bytes of $320 \times 200$ raw color indices. Both arrays XORed with `0x55`.
3. **`SXONIX.DAT`** (160 bytes)
   * High score table of 10 entries $\times$ 16 bytes (score, level, name strings: `timka`, `sergej`, etc.).

---

## 2. Integration into RevealLine (`go_test`)

The reverse-engineered mechanics, photos, and structure were integrated as follows:
* **Community Pack**: [`game/content/packs/sxonix-1994-classic.json`](../game/content/packs/sxonix-1994-classic.json)
  * Format: `xonix-pack.v1` (`xonix-core.v2`).
  * 13 progressive levels, mapped 1:1 to the 13 authentic photos from `SXONIX.PIC`.
  * Visual Overrides: Embedded Base64 PNG data URLs preserving the authentic VGA palettes.
  * Theme: RevealLine Retro (*1994 Forever*).
* **Community Navigation & Routes**:
  * Route: [`game/communities/sxonix/index.html`](../game/communities/sxonix/index.html)
  * Registered in: [`game/community-routes.mjs`](../game/community-routes.mjs) (`slug: "sxonix"`, `editionId: "sxonix-1994-classic"`).
  * Listed in: [`game/communities/index.html`](../game/communities/index.html) directory card.
* **Verification**:
  * Headless browser integration test [`game/test/community-friendly-host.test.mjs`](../game/test/community-friendly-host.test.mjs) passes 25/25 assertions including `sxonix` routing and practice handoff.

