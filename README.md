# Z-Library 书单批量下载工具（本地版）

运行在电脑本地的轻量级 Z-Library 书单批量搜索与断点续传下载工具。零前端构建工具、无数据库，所有配置与队列均保存在本地 `data/` 目录。

## 快速启动

```bash
npm install
npm start
```

启动后在浏览器打开：**http://127.0.0.1:3456**

## 如何获取 `remix_userid` 和 `remix_userkey`（推荐方式 A）

1. 在浏览器中打开并登录你的 **Z-Library 专属域名**。
2. 按 `F12`（macOS 为 `Cmd + Option + I`）打开开发者工具。
3. 切换到顶部的 **Application（应用）** 标签页。
4. 在左侧菜单展开 **Storage → Cookies**，点击当前的 Z-Library 域名。
5. 在右侧列表中找到并复制以下两项的 `Value`：
   - `remix_userid`
   - `remix_userkey`
6. 粘贴到本工具右上角「设置」面板中，点击「保存配置」并「测试连接」即可。

> 也可以在设置中切换到「方式 B：邮箱密码快捷登录」，自动换取并保存上述凭证（不保存明文密码）。

## 目录说明

- `server.js`：Express 本地服务（仅监听 `127.0.0.1:3456`）
- `services/config.js`：本地配置读写（`data/config.json`）
- `services/zlib.js`：Z-Library 接口封装、代理适配与流式落盘
- `services/queue.js`：两步式批量搜索与断点续传下载队列（`data/queue.json`）
- `public/`：纯 HTML + CSS + 原生 JS 控制台
- `downloads/`：默认电子书保存目录（可在设置中修改为任意本地路径）
