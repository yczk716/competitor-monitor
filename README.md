# Competitor Monitor — Developer App Lifecycle & Change Tracker

[English](#overview) | [中文说明](#中文说明)

## Overview

**Competitor Monitor** is a Node.js web platform and scheduled collection service that tracks mobile developers' app portfolios across Android distribution channels, detects version updates / removals / new releases, and generates structured diff reports.

### Key Features
- **Sliced Scheduled Collection**: Time-sliced collector triggered via HTTP API + `systemd` timers (`deploy/`) to distribute requests cleanly across the day.
- **Encrypted Credential Vault**: Local AES-encrypted credential store (`lib/cred-vault.js`) with masked logging and account pooling (`lib/qimai-account-pool.js`).
- **Diff Snapshots & Web Dashboard**: Side-by-side project comparison, change timelines, and read-only guest mode protection (`web/`).

### Quick Start

```bash
npm install
cp .env.example .env
cp config/watchlist-qimai.example.json config/watchlist-qimai.json
node server.js
```

### 中文说明

**竞品监控平台**是一款基于 Node.js 的移动应用主体监控工具：配置目标开发者后自动采集其名下 App 的全渠道在架状态与版本变动，并输出结构化变更报告。

- **加密凭证库**：内置本地凭证加密模块与账号脱敏显示，所有真实 Cookie、密钥与快照均存放在被 `.gitignore` 忽略的 `runtime/` 与 `data/` 目录。
- **开箱示例**：真实监控列表已剥离，请复制 `config/watchlist-qimai.example.json` 为 `config/watchlist-qimai.json` 后按需配置。

## License

MIT License — see [LICENSE](./LICENSE).
