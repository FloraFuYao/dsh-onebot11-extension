# 发布前检查（给自己看）

这份清单是**往 GitHub 推之前**逐条过的，不是给人读了就能用的文档。

## 每次推之前

1. `node --test` 全绿（这台机器上 `node --test` 可能 spawn 失败，就逐文件 `node test/xxx.test.js`；
   Linux/mac 上直接 `npm test`）。
2. `npm run check:encoding` 通过：`.js/.json/.md/.yml` 是 UTF-8 **无 BOM + LF**，`.ps1` 是 **BOM + CRLF**。
3. `node --check` 过一遍改过的 `.js`。
4. CHANGELOG 有对应条目；`package.json` 的版本号跟着动。
5. **确认没带机器信息**：账号、群号、token、WebUI 地址、本机绝对路径、个人人设文本、个人脚本名。
   - 快速扫一遍：`git grep -nE '[0-9]{9,11}|token|api[_-]?key|[A-Z]:\\\\|/Users/'`
   - 人设文本只应该出现在配置示例里，而且要是通用的"群聊小助手"。
6. 没提交进仓库的东西：`node_modules/`、`config.local.*`、`*.log`、`data/`（`.gitignore` 已覆盖）。

## 首次发布前还要补齐

- [ ] `package.json` 的 `repository` / `homepage` / `bugs` 指向真实仓库地址
      （现在是空的：仓库建好后再填，别写占位符）。
- [ ] README 里的 `<包一仓库地址>` / `<本包仓库地址>` 换成真实 URL。
- [ ] `LICENSE` 的版权方写的是 contributors，不是某个人的账号。
- [ ] 两个仓库**并排放**时 `npm install` 能过（包二依赖 `file:../dsh-OneBot11-backend`）。

## 不做的事

- 不把运行时数据、日志、会话记录、二维码图片提交上来。
- 不在仓库里写"某台机器怎么配"的说明——那属于部署方的私有配置。
- 不复制上游（NapCat / LLOneBot / Lagrange / 其他桥接插件）的实现代码；
  需要行为时读文档或黑盒观察，自己写。
