# Measured on testnet

Run of 2026-12-16T22:59:39.498Z (proofs/testnet-run.json). Fees are what the network charged; time runs from submission to confirmed result, seen from the client.

- transactions: 36
- total fees: 4.5659 XLM
- median confirmation: 3.6 s, slowest 29.8 s

| Step | Fee (XLM) | Confirmed in (s) | |
|---|---:|---:|---|
| trustline + swap XLM->USDC | 0.00002 | 6.9 | [tx](https://stellar.expert/explorer/testnet/tx/5a0b73f886844a6ded2669259ed71ac3f29d30f436ad4c3bd60755d6b7c1214d) |
| trustline + swap XLM->USDC | 0.00002 | 6.9 | [tx](https://stellar.expert/explorer/testnet/tx/f9d445e09318e89a9c809a8d59f395f8ba0a5f575cc0f0598b3fccf4c477552c) |
| USDC trustline | 0.00001 | 6.9 | [tx](https://stellar.expert/explorer/testnet/tx/826ff70393506eee9115a22d56bd2f8171a73c30af44483a4174e964961ab646) |
| trustline + swap XLM->USDC | 0.00002 | 6.9 | [tx](https://stellar.expert/explorer/testnet/tx/2c17b1c3438f3afc0b1654420c3e58136c028a7b3a597a0e19027a7678119bfc) |
| trustline + swap XLM->USDC | 0.00002 | 7.2 | [tx](https://stellar.expert/explorer/testnet/tx/b18d670206d1c76598316df236e2c9eae928c8597d8405250aae1d1030904496) |
| issuer sets authorization flags | 0.00001 | 3.1 | [tx](https://stellar.expert/explorer/testnet/tx/42cf1f7cda2979c122eb666b4657f50a2d8336628827ac6b9fb7d83f37b2e5d3) |
| deploy tMMF Stellar Asset Contract | 0.02266 | 4.3 | [tx](https://stellar.expert/explorer/testnet/tx/28c1e01449eff33d8cb01654594bdeef8a3d9d7832017b166ccbd7ee48f87d41) |
| deploy fund | 0.02598 | 3.6 | [tx](https://stellar.expert/explorer/testnet/tx/3dac44a3885705d6c9c839e278d3c2f4d2ca51f138ac93c1f34c2a8c769067bd) |
| issuer hands the tMMF SAC admin role to the fund contract | 0.00038 | 29.8 | [tx](https://stellar.expert/explorer/testnet/tx/fe76e3f107d3de178be4dece78ea850cbfed61348d1fffa10e93c5224c8cca1c) |
| deploy oracle | 0.01736 | 3.7 | [tx](https://stellar.expert/explorer/testnet/tx/6e1d4249611915ca28c5eaa8d9f9e22757e9edefda4f1e44dfa984ce2bebbd8c) |
| register NAV publisher | 0.11261 | 3.7 | [tx](https://stellar.expert/explorer/testnet/tx/f3089ada472fb4a8b7fbc6313eeb969f656158561e987026bb0abfb19e23d527) |
| publish tMMF NAV = live USDY NAV | 0.52225 | 6.1 | [tx](https://stellar.expert/explorer/testnet/tx/a86bfc6bc9d8095174e4bd1106acab9b17da02ef4f7ae86e19bdcdbf9fa7b657) |
| deploy facility | 0.07492 | 3.6 | [tx](https://stellar.expert/explorer/testnet/tx/0cc65738dfff1b503133f5c8384205dae0ec2974e1dd2acf7e494e419305297d) |
| list tMMF as collateral | 0.23334 | 3.6 | [tx](https://stellar.expert/explorer/testnet/tx/7671d3b751c0435f5a7ad9d6fd4b1f2ce87b4cc7309a06ea5b245e9d1af185c1) |
| tMMF trustline | 0.00001 | 4.3 | [tx](https://stellar.expert/explorer/testnet/tx/562d17a5267fcaa4729f82be2c0b549728b65ab94e8544d34176c47d8a700638) |
| tMMF trustline | 0.00001 | 4.3 | [tx](https://stellar.expert/explorer/testnet/tx/e0875561e2bc6ed57196a73a07954eb68f1fa9f59485164f5292567fdca74a8f) |
| fund approves the facility as a holder | 0.04554 | 6.3 | [tx](https://stellar.expert/explorer/testnet/tx/95a34784de737955532b0c7b42167f4798d5bc961fefbb4ad5edbb2fd7086700) |
| fund approves the borrower (KYB) | 0.00053 | 3.6 | [tx](https://stellar.expert/explorer/testnet/tx/cee9b84c92f4fc8174b52896c74cd91ddca4a30161c48f09ecafde27e1b4f7d8) |
| fund approves the liquidator | 0.00053 | 3.6 | [tx](https://stellar.expert/explorer/testnet/tx/caf08536807e6e3c7146c08e4b748b359680cdfcd4732cb21e4ac99cbd821824) |
| borrower parks 5,000 USDC of treasury in the fund | 0.45669 | 6.1 | [tx](https://stellar.expert/explorer/testnet/tx/c436f01512dd2d1eb55e9fb7ad7b2cab66a5c818cdfd71d161e4466a6c65a8a9) |
| credit desk approves the borrower | 0.27938 | 3.6 | [tx](https://stellar.expert/explorer/testnet/tx/a6103aee261d91cc15d3de0470e76134453621658693bfbd81bab5ff8375703e) |
| lender deposits 8,000 USDC | 1.39024 | 3.6 | [tx](https://stellar.expert/explorer/testnet/tx/5d9be3fdd30e9d913b48c66417814c3a282cd58c4be6a734d357eb11e3def0fa) |
| borrower pledges 4,000 tMMF | 0.04906 | 6.1 | [tx](https://stellar.expert/explorer/testnet/tx/d3e962bdfa4d79c9c85a20548a09ee4f239e75bc172d4a83aeeec6ec496e21f3) |
| draw 2,500 USDC paid straight to the payout partner's M address | 0.28680 | 1.8 | [tx](https://stellar.expert/explorer/testnet/tx/fd91aaef94558a6d61926cb5c0d6eb5899824ba36a4a7080b2718442a7d52773) |
| settlement bank pays the draw's W address | 0.00067 | 3.1 | [tx](https://stellar.expert/explorer/testnet/tx/9b8588452044abd48f3f3861140a4a75bc5217698f5da427ae9ff44b3de32dcf) |
| agent attributes the payment: draw 1 closed | 0.00084 | 3.6 | [tx](https://stellar.expert/explorer/testnet/tx/ebe43ac04ad2f5136c2ff404d10b8485748603c96d630e75fb4dfb9964784763) |
| operator marks today a market holiday | 0.08059 | 3.6 | [tx](https://stellar.expert/explorer/testnet/tx/585a36a5d21877cecec0edb05fb8598be4bed47caba9c11581bdba28947e0f37) |
| operator reopens the market | 0.00034 | 3.6 | [tx](https://stellar.expert/explorer/testnet/tx/c9a26c106130493781dbcadfdd5a039ce929a35df714cf55f9646e35992b91c7) |
| draw 3,000 USDC for 40 seconds | 0.28680 | 6.1 | [tx](https://stellar.expert/explorer/testnet/tx/39c613d618b1b549ea62edfe88a501ba5b74874d3402a8156f8c8601d030fe3b) |
| anyone opens a margin call on the overdue borrower | 0.00044 | 3.6 | [tx](https://stellar.expert/explorer/testnet/tx/2c0cc516578f2f6eeabc75890be1743cdf082288f76653516c570a0151a6b702) |
| seize the pledged tMMF into a lot | 0.31510 | 3.6 | [tx](https://stellar.expert/explorer/testnet/tx/fd6223e0d3d1046ddfbd356aeeaf96b01e5eac28b468af833ca59b573ff84d94) |
| liquidator buys 1,200 tMMF | 0.00193 | 3.6 | [tx](https://stellar.expert/explorer/testnet/tx/9dd85acf8cc6e2c78de323e96db6ef1b89305cbc40149fe6ccd6734c150e1aa1) |
| facility redeems only what the debt still needs | 0.35702 | 3.6 | [tx](https://stellar.expert/explorer/testnet/tx/e8e72ed92fce8e32bd7e190c258b4c48b8e8c393e3c64389de3151ee1047afda) |
| claim redemption proceeds | 0.00140 | 3.6 | [tx](https://stellar.expert/explorer/testnet/tx/29e258461b7a3a2d890bdcb0d2955342303c34bfa10fc7157f4d25a04d1b5867) |
| resolve: unsold tMMF and surplus go back to the borrower | 0.00123 | 3.6 | [tx](https://stellar.expert/explorer/testnet/tx/937593f2484a82ab2199ed0064171280d6f6b34a4115d3f2a7188d647e8fd2cc) |
| lender withdraws every share | 0.00109 | 6.1 | [tx](https://stellar.expert/explorer/testnet/tx/a3227153ebff8c385dbedb7791f6af662147c90adfcb8c344e31d1ac663d97f7) |
