// Where the page reads from: the backend (server/, on Railway once deployed), an index. What a wallet signs is built
// from the anchors pinned below (the market, the farm programs) and the nodes the page asks directly, not from it.
window.LPM = {
  site: "https://proofs.leanclient.app",
  api: "https://lpm-api-production.up.railway.app", // the devnet deployment (Railway); empty: the same origin
  cluster: "devnet",
  // the published record log begins here (unix time): the watchdog checks the Awards from then on. The devnet
  // config's Awards before it were made by test runs against a local backend.
  watchFrom: 1796872600,
  // The market the page moves funds through, by cluster: its program, its config and the $LEAN mint, pinned here, in
  // the site's own file, not taken from the backend (which could name another program, config or mint). Every
  // transaction the page builds uses these and what it reads from the chain itself. null: not deployed there, and
  // the pages send nothing. (The earlier market programs are not pinned: the page builds nothing for their
  // bounties; the crank releases and refunds them.)
  markets: {
    devnet: { program: "88nS37ZUkjn15uGo7RoxTW3rPj56nJ11nBApmNMAfEPo", config: "Bx9fFP1ZTUjhjDeT5W9xvfjV8mGvehAn8mbDGtQRjKy", mint: "ErxbqYFSZU4iUvUvXMEmfhdvKB7RLeEwkfEZ2jz3UgzP" },
    "mainnet-beta": null,
  },
  // The reference farm's programs, by cluster: the one in force and the superseded ones whose positions still claim
  // and exit; `token2022`: the program takes Token-2022 mints. Pinned here like the market: the farm page builds
  // Open, Stake, Claim and Exit for these programs only, from accounts it reads from the `verify` nodes below.
  farms: {
    "mainnet-beta": { program: "3njEVuKyErGktSvog5Z8UAa9ivCaCStKPmSRPx9oVw4x", superseded: [], token2022: true },
    devnet: { program: "39VjbTbcV2BHxkvPRyJJDcTSADiZ2ehhgVqy8Ruc9vKM", superseded: ["8nsfjAc2C9Ar7joqwqrSMvoXPMsr1McuxucbNfXHq8w2", "GYHtKD4fzYYdVFyHjSFApeF9zFa9zuiJsAdHoJNoZXWb"], token2022: true },
  },
  // The fair-presale launch programs (lean-launch), by cluster and venue: v5 and separate capped programs for native Lean AMM v2, the legacy Lean AMM copy,
  // Raydium CPMM and Meteora DAMM v2, { program, build (sha256 of the deployed .so) }; null: none. Pinned here like the
  // market: the pages build Announce, Contribute, Claim, Refund, Reclaim, TeamClaim and Finalize for these programs only.
  // `build`, `size`: the SHA-256 and length of the build's .so (lean-launch build/SHA256SUMS): F2, read by the pages; on
  // mainnet they build nothing for a program that is not frozen and of exactly these bytes (followed by zeros).
  // v5 (the pool and LP terms), deployed 2026-12-11 on both clusters (lean-launch DEPLOY.md §4.9 and devnet.json:
  // --final, each dump equal to its build) with their frozen lookup tables. The v4 mainnet programs (3n692Frk…,
  // AYfyDUMD…, 3mYWY2kg…) stay on chain unused: mainnet uses v5 or the separate capped family.
  launches: {
    "mainnet-beta": { amm: { program: "FgaGBnR2mw3Yjqifmb78JXBpDXHH2FkxbCxutHBdx44N", build: "9b2d5ff0a40747543fd9380296e3cb45cded508f801785404eb10b2d1b8d17c0", size: 61504 },
      cpmm: { program: "Hg6wmthzWZcsZAK2iq4kRSxYxVKLpyCgQGsfhbd3XLgd", build: "be58b16362b15034f0a4074f912dc78ea515f6b10da5941ce5bcb5a7f761f4cd", size: 66944 },
      damm: { program: "C6ajA8V37cYSuDwxaiegExSAZ5CZNghs2ToXQwDLYFsj", build: "e3b35b3a75470bad4724b370adc174881e33608768071b57c24c6e1085ef3028", size: 64224 },
      scheduled: {
        ammV2: { program: "GCck9xGUuG2ywejB7KAcP6uxtosDe5rnJKw6vJyS8JaF", build: "1f11983aca1dd5f5f9d6f37895419a503fbc12471bc2a3bd6c1ad9d36f618de8", size: 72304 },
        ammV2Fees: { program: "9B4bhHEJaPpV1YQNfuR7SrXN3TweugAso1t95wR8TXKH", build: "51942d54e228dd26d8830c1903dcfc020640e790e160e7f380a2d62233c2ea61", size: 71192, configurableFees: true },
        amm: { program: "AAkKydMUJ2yYQ2dp2Tog4rjFzFVUokvDeZCBgZC2XHBM", build: "6a4b47d2820abeea3ad229e418f13f42ee68df11d352df5f53a3d73c788869a1", size: 68184 },
        cpmm: { program: "Dux8qZcmKKnuwZ2Jkvo9Q11Qzm9HLVopgmUzUiqDGX87", build: "0e456244dccd0d51b3e2b385d8ebb920374b8a0e597d46ec4db1678fed324869", size: 73888 },
        damm: { program: "72djvBXHUyKVocCWVBXY1FXheruWignF3tUD9NDVyWcV", build: "d65ff14b37ccc002ac1ed3fb8e376147219cf84aaf64ea97c4b9cfcb15099886", size: 70904 },
        capped: {
          ammV2: { program: "5yWdcV6zERowB67UScWYwjSuv5UxXunZKccfEgHHuLi9", build: "d06101af759c6aac282c214008d7aee7d1f8f2d49d662a50d6a8ed6b22412a5b", size: 69040 },
          ammV2Fees: { program: "CcTZirMgNUhuwqC8Z8MjUB1LiW6v7cgrUNym9mGvLuyP", build: "33ab5cf42363ced85e0eb4e3f955463edf531f8361429c9340b8fc8c1f636319", size: 73112, configurableFees: true },
          amm: { program: "H8dEFBTsKrrSBcxUwi41XUKaMnm4DYvmTsinxtRX6xZe", build: "aad54598bc4e766a93839184bb20fd17e164a8265afa4aaf3075a9177886006f", size: 64920 },
          cpmm: { program: "8KDmVqCoA5XdPvr47KvAuLNkKk5mBjAQ7PCrYRj5aas9", build: "0fd66b9bcf3ed6696673fe08049dc58bee0ef71ab86020d2655fdf32acf98c72", size: 70608 },
          damm: { program: "2VVacvTkd2up2KryCvdzcv4PVgnVgqnF3ZFvYukR94Y7", build: "3da2c7c3598d4760effdd5653644944b4a3f4c7977033a0c2e9accf43d9696cd", size: 67640 },
        },
      },
      capped: {
        amm: { program: "3dpY9YvXzBcJSJyd5WVVZTuGb62JAx8jrzeEXh5gjzsx", build: "4500ff8db0573a0e400fae2961ec4a8f567feaf654e575e2c5ec48ee94200f8d", size: 60400 },
        cpmm: { program: "8tuBuzJUJmZJoio3ABmb72hK3BqtiVwoVkZbaADjWQZk", build: "64651b932f30a23f2447896231bee2390c4799eb3d0ba567e6789e09cbae1ce7", size: 65832 },
        damm: { program: "DgQE5a31dfH57LTQhQQqRSfbTtoeCdmGPw3cWPXBiQL7", build: "16b0e03636eb113a8cf503b1703a6be7e1db602994b1401fef5f64ba158bfe38", size: 63120 },
      },
      alt: "zUuxR62oX9oAEewDyX8ZgkwCcWsBt5o4hZR5Ch9BXqR" },
    devnet: { amm: { program: "BWrehXKKiqkMo3hdeBRZG5Y6ycDyd6br5H6myBzftsdz", build: "ac2e621a4843436d7ad00ab425aa34920f7609a54e38a5ecd7c6b37ed70df169", size: 68064 },
      cpmm: { program: "13uzgVZ3NRvEVkLjioR7aVtPSaQ6Gz5PFfGLc6K53bz", build: "98660f977b7efa73e5ef32f90ce4878a082d77e3ccf9fed4dd7dddb0570d029c", size: 73768 },
      damm: { program: "MtzDSP86sqUBHzSFayUE23MG6PfgoGYYE2ZvgF9v5dK", build: "3ac3e9919a1332a0fbc4e9e6bad98574e91eaef79cc072d545582ba398d41014", size: 70784 },
      alt: "5au8bW9zybU2DE9W1t4BLMKcdypJirRWbcUrh6o2exkR" },
  },

  // Nodes the page asks directly (not through the backend's relay) before it builds a transaction or calls a vault
  // canonical. All are asked; at least `verifyMin` must answer and all that answer must give the same bytes. On
  // mainnet two is the least, whatever is written here. These are public endpoints that answer a browser today
  // (2026-12-10; OnFinality was dropped for answering 429 to every request; leorpc on 2026-12-11 for refusing browsers). Mainnet's second node is the owner's own (Helius): `__MAINNET_RPC__` is replaced in the deploy export only (scripts/deploy-site.sh), never committed.
  verify: {
    devnet: ["https://api.devnet.solana.com", "https://devnet.rpcpool.com"],
    "mainnet-beta": ["__MAINNET_RPC__", "https://solana-rpc.publicnode.com"],
  },
  verifyMin: { devnet: 1, "mainnet-beta": 2 },
};
