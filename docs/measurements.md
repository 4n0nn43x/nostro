# Measured on testnet

Run of 2026-12-20T10:05:40.108Z (proofs/testnet-run.json). Fees are what the network charged; time runs from submission to confirmed result, seen from the client.

- transactions: 42
- total fees: 2.8485 XLM
- median confirmation: 3.6 s, slowest 6.9 s

| Step | Fee (XLM) | Confirmed in (s) | |
|---|---:|---:|---|
| trustline + swap XLM->USDC | 0.00002 | 1.8 | [tx](https://stellar.expert/explorer/testnet/tx/bcd7be57d8aaddd99c1681af5f7399cd19177588a17a9f08618031cdd7b4521e) |
| trustline + swap XLM->USDC | 0.00002 | 1.8 | [tx](https://stellar.expert/explorer/testnet/tx/8b9c9c2323de7827c224c14f0b7a93ff9343947ceb0170ff387070bd78ca9a90) |
| trustline + swap XLM->USDC | 0.00002 | 1.8 | [tx](https://stellar.expert/explorer/testnet/tx/9b657f1767d81f8253936a264c4a5de4edc7d186bd5980a1988ad02ad5a1f921) |
| trustline + swap XLM->USDC | 0.00002 | 1.8 | [tx](https://stellar.expert/explorer/testnet/tx/2144788e73f7228fd5f82ab2b357405a912989f5277579b4f014230e24cbb4ad) |
| USDC trustline | 0.00001 | 1.8 | [tx](https://stellar.expert/explorer/testnet/tx/9cbf0b93678f19fd7ce1a563edc61d5dedf83249b462cb5394af8bc1956aad50) |
| issuer sets authorization flags | 0.00001 | 4.4 | [tx](https://stellar.expert/explorer/testnet/tx/1497d7e3f0e6b8a5764bb9be469b2714a3e501f3d5b42960467fa51644f8b61d) |
| deploy tMMF Stellar Asset Contract | 0.03432 | 4.5 | [tx](https://stellar.expert/explorer/testnet/tx/de3dcd936fa54d4103e68bd0b0406b2fccc18cc24385aa647a6237239dbf8924) |
| deploy fund | 0.03931 | 1.9 | [tx](https://stellar.expert/explorer/testnet/tx/7d09d894f03832877a9e66cdd398808c011d9380d07c35d8358ff8459289e786) |
| issuer hands the tMMF SAC admin role to the fund contract | 0.00038 | 6.2 | [tx](https://stellar.expert/explorer/testnet/tx/b8f212f46c9765af69cd1de476fdabc5e5e516a6df54ae5df5ce4728af2537d0) |
| deploy oracle | 0.02618 | 2.0 | [tx](https://stellar.expert/explorer/testnet/tx/988747d7a2e8ee3cc02518fac0bc29c0423e32b0947a84b3a287667d043817fd) |
| register NAV publisher | 0.17141 | 6.1 | [tx](https://stellar.expert/explorer/testnet/tx/3bd0eaff419faceffa069e580730abe26025727f089fc77415a821c9c605de8f) |
| publish tMMF NAV = live USDY NAV | 0.79567 | 3.6 | [tx](https://stellar.expert/explorer/testnet/tx/4d42630055f46f2b78ee74e17ae29765cdcc20cfb4815e2256201f2abe9d8090) |
| deploy facility | 0.11369 | 3.6 | [tx](https://stellar.expert/explorer/testnet/tx/52dbbadd95cf1f33fbab00e0303c3cb58fe5d16004cdda864fe0a65d623d7c1c) |
| list tMMF as collateral | 0.09149 | 6.1 | [tx](https://stellar.expert/explorer/testnet/tx/cf7e09c06ddd0ffc7cf9a5006c63e750a02144c1dca328fd6889c51cc0ecdfdc) |
| keep lending while the fund is closed, at 80% of each limit | 0.00324 | 3.6 | [tx](https://stellar.expert/explorer/testnet/tx/cc740dee65a187f9e9dfb218a8d49b35dbd31b162f793681691aa2f2d3826c96) |
| tMMF trustline | 0.00001 | 3.2 | [tx](https://stellar.expert/explorer/testnet/tx/9c3e00c0e259f26c3d9ef9d04e9cb2dbcc5399fea74f0c67f0cb755b012d7aae) |
| tMMF trustline | 0.00001 | 4.6 | [tx](https://stellar.expert/explorer/testnet/tx/503a16994c64b86b6461bf40b7f5a3e8c9cd06a32f64773cb70c85e69836ab29) |
| fund approves the facility as a holder | 0.06904 | 3.8 | [tx](https://stellar.expert/explorer/testnet/tx/b56dc7ce24624c0464e24b9495b1f9972bdded01219aee4f78dba332ebc06113) |
| fund approves the borrower (KYB) | 0.00053 | 6.2 | [tx](https://stellar.expert/explorer/testnet/tx/4d55f872bb6334932db7399cea8788d604f1997f1696eee23dbeec2902e2acd2) |
| fund approves the liquidator | 0.00053 | 3.6 | [tx](https://stellar.expert/explorer/testnet/tx/db02f8d29fcc2968b9e04d6599a77277b2857d47bd44b421589919e0ac4b13fe) |
| borrower parks 5,000 USDC of treasury in the fund | 0.19707 | 3.6 | [tx](https://stellar.expert/explorer/testnet/tx/8450ec03dbe6bf3bcdb5f256c10e0412a8e83670716e135fef50b79ccaa7514e) |
| credit desk approves the borrower | 0.10679 | 3.6 | [tx](https://stellar.expert/explorer/testnet/tx/8bff542c24628c1747fc4c6c2f10c7120063b1b0c23f93aabd0e6c35870a7591) |
| lender deposits 8,000 USDC | 0.50452 | 6.1 | [tx](https://stellar.expert/explorer/testnet/tx/b532ae13f7794f4cf15661058bdb85560f064a4c5f28c5fca85c11996efd6499) |
| borrower pledges 4,000 tMMF | 0.01930 | 3.7 | [tx](https://stellar.expert/explorer/testnet/tx/e77d138c425bcfe6f8e2a8123b9ed22c502cf516a8fac4f394e1e54c7a0349e5) |
| draw 2,500 USDC paid straight to the payout partner's M address | 0.11036 | 3.6 | [tx](https://stellar.expert/explorer/testnet/tx/cd344c6dfb1d591dc26795d55f46d56ce83d6d437e386c2fbe95fb23b01e9acd) |
| settlement bank pays the draw's W address | 0.00067 | 6.9 | [tx](https://stellar.expert/explorer/testnet/tx/1b6f4863f086df87469ec2592d0ca2b397a3df983f6fbc761be085bff6d6adc9) |
| agent settles the payment: draw 1 closed, the excess goes back | 0.04445 | 3.7 | [tx](https://stellar.expert/explorer/testnet/tx/d3c2ee8a536f0bcd3bce73c619221e34173ae7655a6ad21d8074f73582f649f7) |
| operator marks today a market holiday | 0.03103 | 3.8 | [tx](https://stellar.expert/explorer/testnet/tx/f379675cde9893c97391d135d5915c931e0637f4037826aa1c1a8505655df147) |
| holiday draw: 1,000 USDC within the holiday limit | 0.11044 | 3.6 | [tx](https://stellar.expert/explorer/testnet/tx/66001f154ccbf131991fa47eb2e20bb0c473d6c82dbfd15d0fd191834e2dc9c6) |
| borrower repays the holiday draw | 0.00138 | 3.7 | [tx](https://stellar.expert/explorer/testnet/tx/8722bebfc573fa95e0fd397ea700f161d15ff7b22954fc32263fa4f928255ecc) |
| operator reopens the market | 0.00034 | 6.1 | [tx](https://stellar.expert/explorer/testnet/tx/c52caae819e6fb37900eae909c807ede8c4b7f7ffae771e5fdfc0d46792d839d) |
| fund freezes the borrower | 0.00062 | 3.6 | [tx](https://stellar.expert/explorer/testnet/tx/2bf5de0d697f2bea1890428d3792f849483db7aafa84f00829444be48f9de131) |
| fund lifts the freeze | 0.00053 | 1.8 | [tx](https://stellar.expert/explorer/testnet/tx/9cdec1f4526e153008f63856d53818eb38285256c1a471bc06c355b94555cbdf) |
| fund claws back 100 tMMF of the borrower's pledge through the facility | 0.00072 | 6.1 | [tx](https://stellar.expert/explorer/testnet/tx/fd2530eb2eb0ea13c6512d2b6e03ba28837bbe3fcfcd03863680d389e6d567d3) |
| draw 3,000 USDC for 40 seconds | 0.11046 | 6.2 | [tx](https://stellar.expert/explorer/testnet/tx/ec1c4fa693e53e44b976ba5cc5dde7fe17b72a81bf264eeaf0e5802b7b805110) |
| anyone opens a margin call on the overdue borrower | 0.00044 | 3.6 | [tx](https://stellar.expert/explorer/testnet/tx/7b6ed84feb1b2d2264bb00a276dd589643003a926425aba7efffc87d1d696344) |
| seize the pledged tMMF into a lot | 0.12080 | 3.6 | [tx](https://stellar.expert/explorer/testnet/tx/aa8f99dc55930897283c47e034e0ff568a45634d71cbf398d7e8d4156608ad40) |
| liquidator buys 1,200 tMMF | 0.00194 | 3.6 | [tx](https://stellar.expert/explorer/testnet/tx/651f1f41f490789ff926581ad829b6d2b1a1c96620509d9c632fd6818453292e) |
| facility redeems only what the debt still needs | 0.13694 | 3.6 | [tx](https://stellar.expert/explorer/testnet/tx/297197d36954f6f0f0972823199ceaec0e618f794b782aa986795d1137b34e73) |
| claim redemption proceeds | 0.00140 | 3.8 | [tx](https://stellar.expert/explorer/testnet/tx/acc269f92b958e643d814c396c760dee0ce10befb1909728f6b272d3b1347584) |
| resolve: unsold tMMF and surplus go back to the borrower | 0.00123 | 3.7 | [tx](https://stellar.expert/explorer/testnet/tx/c692f10e09c62e084bb54679619673264688541f79bc2903c0f830e7cff5e447) |
| lender withdraws every share | 0.00109 | 3.6 | [tx](https://stellar.expert/explorer/testnet/tx/c8b61575bc7285d1d1bd13f8bb885c0440686f40558ab675f392c6ca08e22ebd) |
