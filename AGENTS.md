# 仓库工作约定

## 自动打标签与推送规范

本仓库已固化「每次提交、推送都打一次版本标签」的流程：

1. **自动打标签（`post-commit` + `pre-push`）**
   - Git hooks 目录已配置为 `.githooks/`（`git config core.hooksPath .githooks`），`bun install` 会通过 `package.json` 的 `prepare` 脚本自动同步本地配置。
   - 每次 `git commit` 后，`.githooks/post-commit` 会调用 `scripts/auto-tag.sh`：若当前 `HEAD` 尚无 `v*` 标签，则基于最新 `vX.Y.Z` 标签自动递增补丁号（如 `v0.3.0` → `v0.3.1`）并创建附注标签（`git tag -a`）。
   - 每次 `git push` 时：
     - 本地已开启 `git config push.followTags true`，随分支推送自动附带可达的附注标签；
     - 若 `HEAD` 尚未打标签（例如提交时跳过了 hook），`.githooks/pre-push` 会在推送前自动补打标签并推送到远端。

2. **正式发版（次版本 / 主版本）**
   - 如需手动指定版本号（例如 `v0.4.0`）而非自动递增补丁号，提交时加 `SKIP_AUTO_TAG=1`：
     ```sh
     SKIP_AUTO_TAG=1 git commit -m "chore: release v0.4.0"
     git tag -a v0.4.0 -m "chore: release v0.4.0"
     git push
     ```
   - 推送 `v*` 标签会触发 `.github/workflows/release.yml` 自动创建或更新 GitHub Release。
