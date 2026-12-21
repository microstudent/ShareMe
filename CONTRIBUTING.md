# 贡献指南 / Contributing Guide

感谢你关注 **ShareMe**！欢迎通过 Issue 或 Pull Request 参与改进。  
Thank you for contributing to **ShareMe**! Issues and Pull Requests are welcome.

## 🇨🇳 中文指南

### 开发流程
1. Fork 本仓库并创建新分支（如 `feat/ntp-sync` 或 `fix/wifi-direct-retry`）。
2. 提交信息请尽量保持简洁清晰，推荐使用 [Conventional Commits](https://www.conventionalcommits.org/)（例如 `feat:`, `fix:`, `docs:`, `refactor:`）。
3. 如果改动涉及同步协议或核心架构，请同步更新 [CORE_DESIGN.md](CORE_DESIGN.md) 与 [README.md](README.md)。
4. 发起 Pull Request，并按模板说明改动内容与验证方式。

### 注意事项
- Android 工程需使用 Android Studio（JDK 17+，SDK 34）编译与真机联调 Wi-Fi Direct。
- 请勿在 PR 中提交无关的 IDE 个人配置或密钥信息。

---

## English Guide

### Workflow
1. Fork this repository and create a feature/fix branch (e.g., `feat/ntp-sync`, `fix/wifi-direct-retry`).
2. Write clear commit messages following [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`, `docs:`, `refactor:`).
3. Update [CORE_DESIGN.md](CORE_DESIGN.md) and [README.md](README.md) if your change affects the sync protocol or architecture.
4. Open a Pull Request using the repository PR template and describe how you verified your changes.

### Notes
- The Android project requires Android Studio (JDK 17+, SDK 34) and physical devices to test Wi-Fi Direct.
- Do not commit secrets, signing keys, or unrelated local IDE settings.
