# Measured on testnet

Run of 2026-12-18T09:05:59.854Z (proofs/testnet-run.json). Fees are what the network charged; time runs from submission to confirmed result, seen from the client.

- transactions: 39
- total fees: 2.2759 XLM
- median confirmation: 3.6 s, slowest 6.9 s

| Step | Fee (XLM) | Confirmed in (s) | |
|---|---:|---:|---|
| trustline + swap XLM->USDC | 0.00002 | 6.9 | [tx](https://stellar.expert/explorer/testnet/tx/2e01ea78101b0e094f31f5f583b655fc00a0be8d8a27c2a91e628060c3d92967) |
| trustline + swap XLM->USDC | 0.00002 | 6.9 | [tx](https://stellar.expert/explorer/testnet/tx/101de7c92235c54854cafa2d10dc2102475895d5cb72d8b2324a3bd80f9a627b) |
| trustline + swap XLM->USDC | 0.00002 | 6.9 | [tx](https://stellar.expert/explorer/testnet/tx/fa752a75137e529a06f4dcaf6d5ed79897b1abaf95137ce08bcb500ee085b316) |
| trustline + swap XLM->USDC | 0.00002 | 6.9 | [tx](https://stellar.expert/explorer/testnet/tx/0ce563d50c54d2185650920a703aaf42c9b6be25a47bb8d035207a1dc331aa86) |
| USDC trustline | 0.00001 | 6.9 | [tx](https://stellar.expert/explorer/testnet/tx/3ef5aa343e4229bcc645f693b0ce5ac19c0627c6e960cb911df7161789de8038) |
| issuer sets authorization flags | 0.00001 | 3.1 | [tx](https://stellar.expert/explorer/testnet/tx/d47c8fda9b53b9d3f53b08ed02f8e82fe5b7b9dd328aa7a16c2e581f46f3324b) |
| deploy tMMF Stellar Asset Contract | 0.02869 | 4.4 | [tx](https://stellar.expert/explorer/testnet/tx/30899ff800a48ef031f457fd241377ca4f300dafccbb0ad4dbfc62170a44fab8) |
| deploy fund | 0.03288 | 3.6 | [tx](https://stellar.expert/explorer/testnet/tx/2d6f633705b602c46f8f0937e283718d109f26343f92cf3327c5585b5784fbed) |
| issuer hands the tMMF SAC admin role to the fund contract | 0.00038 | 6.1 | [tx](https://stellar.expert/explorer/testnet/tx/e4d1c5e69ad8775a662311fedad4eb50d134d1972ad7ec9019f3773d8a1d4717) |
| deploy oracle | 0.02192 | 1.8 | [tx](https://stellar.expert/explorer/testnet/tx/14aa0e462548041e2935fa8ed79ab26ceda29b849ee8262e72629da5dd5af98d) |
| register NAV publisher | 0.14301 | 6.1 | [tx](https://stellar.expert/explorer/testnet/tx/69bf02bf2275962cf46c7141250128a74028140f9ba91f890b09a883b2365c51) |
| publish tMMF NAV = live USDY NAV | 0.66363 | 3.6 | [tx](https://stellar.expert/explorer/testnet/tx/ca6c965a1b46b40aa86a06a1c07c52cac6e41a59fcb9b3a886486e1483afb21b) |
| deploy facility | 0.09495 | 3.6 | [tx](https://stellar.expert/explorer/testnet/tx/191f37ff0eff713eced489df2277cd63158267a9461fe1708cc9424e48d7e602) |
| list tMMF as collateral | 0.07641 | 6.1 | [tx](https://stellar.expert/explorer/testnet/tx/df6cd976d1df31c4e4d1c75ed17239fead8165af1cadc995e42459d074a15187) |
| tMMF trustline | 0.00001 | 3.1 | [tx](https://stellar.expert/explorer/testnet/tx/a4d06c4e714378b08e1f006cb43e9df5c7ef5d1c8e5160599d1120ea386ccf5b) |
| tMMF trustline | 0.00001 | 3.1 | [tx](https://stellar.expert/explorer/testnet/tx/fca8be2f06f4ad1ead34f7505b52ae140e3af0bd02038ceeaa0534e924e55362) |
| fund approves the facility as a holder | 0.05769 | 3.6 | [tx](https://stellar.expert/explorer/testnet/tx/523bdfae397c72697342bc986013c1cd59b6a66ca362150315c68a447be71048) |
| fund approves the borrower (KYB) | 0.00053 | 6.1 | [tx](https://stellar.expert/explorer/testnet/tx/929f547e2f1e1644f7355e80409a143f4f6f4216958a0497e95c7aadc3d40b59) |
| fund approves the liquidator | 0.00053 | 3.6 | [tx](https://stellar.expert/explorer/testnet/tx/36ff319f278bfde6007fcad32d5330acc85b17597b55f4158f18c04a4389e799) |
| borrower parks 5,000 USDC of treasury in the fund | 0.16456 | 6.1 | [tx](https://stellar.expert/explorer/testnet/tx/876770122fb3f62668d82a586f0a86e7a358bd0c7f9ddda43879e03fa52aa08e) |
| credit desk approves the borrower | 0.08914 | 1.8 | [tx](https://stellar.expert/explorer/testnet/tx/96191148ef366c8ed5ed5725ea0780a947728829c9f09324a6ef16adfd314807) |
| lender deposits 8,000 USDC | 0.41315 | 6.1 | [tx](https://stellar.expert/explorer/testnet/tx/0889b68640a66d5a5cfb574ac007ce1ed15be4939c75ac624d8809956ff68338) |
| borrower pledges 4,000 tMMF | 0.01626 | 3.6 | [tx](https://stellar.expert/explorer/testnet/tx/5d1af96079adf4cc6568d9412093d90552d2fefa9cedac4284a5d756f79b2ea9) |
| draw 2,500 USDC paid straight to the payout partner's M address | 0.09230 | 3.6 | [tx](https://stellar.expert/explorer/testnet/tx/6f33fe102cb116c733fddbdce0eebb2c448f98d4d0a2599383373d97006e60e5) |
| settlement bank pays the draw's W address | 0.00067 | 1.8 | [tx](https://stellar.expert/explorer/testnet/tx/7392dbe6fabc53880ee8f541b3b6ab56615b50cafca71a9e883d04b98bad4eed) |
| agent settles the payment: draw 1 closed, the excess goes back | 0.03731 | 3.6 | [tx](https://stellar.expert/explorer/testnet/tx/de78bb8fa1bed7c7dd8c3048bba0ad8b7ee51e4479dd264f8f4940c13c2b6fc7) |
| operator marks today a market holiday | 0.02593 | 6.1 | [tx](https://stellar.expert/explorer/testnet/tx/a3646f717f055dfaf00e6ce57cd9b4bb38f0264577590bd0bcbd951e32f9ab23) |
| operator reopens the market | 0.00034 | 3.6 | [tx](https://stellar.expert/explorer/testnet/tx/1d2b830df065b00a96bf4f8459c00f2d65a0b6fa778d3722433b7ab312d52ffb) |
| fund freezes the borrower | 0.00062 | 3.6 | [tx](https://stellar.expert/explorer/testnet/tx/f8bb2576deb4e5b076a194dab51c09ce10c666df2c8fd466f3f61f6437479f4b) |
| fund lifts the freeze | 0.00053 | 3.6 | [tx](https://stellar.expert/explorer/testnet/tx/e8203a3f9ca52897e5aaa9c36f2eef77236c2d4a0114a2f797c6529fb4d983af) |
| fund claws back 100 tMMF of the borrower's pledge through the facility | 0.00072 | 3.6 | [tx](https://stellar.expert/explorer/testnet/tx/144e240f173d3adb18fd97855c22180bcc4bbe865e37e51067f4a363871b8701) |
| draw 3,000 USDC for 40 seconds | 0.09230 | 3.6 | [tx](https://stellar.expert/explorer/testnet/tx/00d26c9f2ba4d73097efd6ff4c84f5f0310c1034f435fe751e42f0a3f739ede9) |
| anyone opens a margin call on the overdue borrower | 0.00044 | 3.6 | [tx](https://stellar.expert/explorer/testnet/tx/f763e21aa4a69c882d17c28521d77b4014d7bbe565624bfa5a3bdef5425a19b0) |
| seize the pledged tMMF into a lot | 0.10086 | 3.6 | [tx](https://stellar.expert/explorer/testnet/tx/a5b0d05639105f464abc01b554da3db8f84830694f6fe0e18c744ff26524c32d) |
| liquidator buys 1,200 tMMF | 0.00194 | 3.6 | [tx](https://stellar.expert/explorer/testnet/tx/0863a1f5d1397bb72c8aacb66c932cbb4c02fe60dc91c62ab15ef8e2e75e9f0c) |
| facility redeems only what the debt still needs | 0.11435 | 3.6 | [tx](https://stellar.expert/explorer/testnet/tx/543906c11a5b63cf5514dabf07c81e2fd5c5db1b5101dbd456a2fb7d9e0cb14a) |
| claim redemption proceeds | 0.00140 | 3.6 | [tx](https://stellar.expert/explorer/testnet/tx/9e57f7bdcbee8c2588c1610b358cb8b5e40833ebe56119b6183a1b63a52f1eaf) |
| resolve: unsold tMMF and surplus go back to the borrower | 0.00123 | 3.6 | [tx](https://stellar.expert/explorer/testnet/tx/77ee0679f5578b64e11a413295c9d7636c88176a0b4ef2278e32cefd6ea8baa2) |
| lender withdraws every share | 0.00109 | 3.6 | [tx](https://stellar.expert/explorer/testnet/tx/e934855f1d060df4f7b1913d42e36079a6a13bc241360775da91444ae0dee41e) |
