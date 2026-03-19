# btyErc20

ERC20 相关订单簿与 H5 前端项目，包含链上合约与移动端页面代码。

[![License: Apache-2.0](https://img.shields.io/badge/License-Apache%202.0-blue.svg)](https://opensource.org/licenses/Apache-2.0)

## 项目结构

| 目录 | 说明 |
|------|------|
| **sol** | 智能合约代码（Solidity），基于 Hardhat 开发与部署 |
| **swap** | H5 页面代码，基于 Vite 构建的前端应用，用于订单簿/兑换等交互 |

---

### sol — 合约

- **技术栈**：Solidity、Hardhat、OpenZeppelin、ethers
- **主要合约**：
  - `OrderBook.sol` / `OrderBookUpgradeable.sol`：支持 ETH 与 ERC20 的限价订单簿，可创建买单/卖单、撮合与订单管理，支持 UUPS 可升级

---

### swap — H5 前端

- **技术栈**：Vite、ethers、WalletConnect、Dexie（本地存储）等
- **功能**：订单簿/兑换的 H5 页面，支持钱包连接、本地 HTTPS 开发等
- **常用命令**：
  - `npm run dev:http`：HTTP 开发
  - `npm run dev:https`：HTTPS 开发
  - `npm run build`：构建生产包
- 环境与 HTTPS 配置等详见：`swap/README.md`

---

## 快速开始

### 环境要求

- Node.js >= 18
- npm 或 pnpm

### 安装与运行

```bash
# 克隆仓库
git clone https://github.com/bityuan/btyErc20.git
cd btyErc20

# 合约（可选：仅需部署或编译时）
cd sol && npm install && cd ..

# 前端
cd swap
cp .env.example .env
# 编辑 .env 和 .env.chain，填入 RPC、合约地址、WalletConnect Project ID 等
npm install
npm run dev:http   # 或 npm run dev:https
```

### 环境变量

- **swap/.env**：复制 `swap/.env.example` 为 `.env`，填写前端所需变量（RPC、订单簿合约地址、WalletConnect Project ID、收款地址等）。
- **swap/.env.chain**：链配置与 ABI，需单独配置；说明见 `swap/README.md`。
- **切勿将 `.env`、`.env.chain` 提交到仓库**；仓库已通过 `.gitignore` 排除。

---

## 安全与开源须知

- 提交前请确认未提交 `.env`、`.env.chain` 及任何密钥、助记词。
- 若曾误提交过密钥，请在仓库中删除该历史或更换所有相关密钥（如 WalletConnect Project ID、RPC 密钥等）。

---

## 许可证

本项目采用 [Apache-2.0](LICENSE) 许可证。
