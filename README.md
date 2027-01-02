# Task Pet · 任务宠物

工作窗口挡住了 CodexHost？桌面上的水獭会显示还有几个任务在跑。展开面板就能看任务名，点一条回到对应的会话。

[English](#english) · [下载](https://github.com/paiwoo/codexhost-task-pet/releases/latest) · [更新记录](CHANGELOG.md) · [反馈问题](https://github.com/paiwoo/codexhost-task-pet/issues)

![桌面浮窗中，一个任务正在运行，两个任务已经完成](assets/task-pet-overview.png)

## 第一次使用

1. 在 CodexHost 插件中心搜索「任务宠物」或 Task Pet，确认扩展 ID 为 `pet-companion-focus`。也可以在插件中心导入 GitHub Releases 里的安装 ZIP。若已安装 Pet Companion，请只启用其中一款。
2. 打开设置，勾选「显示桌面置顶宠物」。独立浮窗需要运行 CodexHost 的电脑安装桌面壳。网页端可以管理宠物和标签页提醒。
3. 鼠标移到水獭上查看任务。左键点击固定面板，再点一次收起。右键打开浮窗设置。点任务名回到原会话。

## 让提醒少一点

| 你想做什么 | 在哪里操作 |
| --- | --- |
| 看任务还剩几组 | 打开「按主会话分组」，把已识别的子任务合在一起计数。 |
| 收起已经看过的完成提醒 | 点「已完成」左边的勾。只清掉当时这组已有的完成提醒，后来完成的任务和其他提醒会留下。 |
| 只看进度，让 [Task Chimes](https://github.com/paiwoo/codexhost-task-chimes) 负责声音 | 打开「仅显示状态」，保留计数和会话入口，停用完成卡和标签页提醒。 |
| 只关注几个主会话 | 打开「只提醒列表中的主会话」，每行添加一个本机主会话链接并保存。未登记、树不完整或超过 90 秒未同步时，列表提醒会暂停。 |

[查看显示与提醒设置](assets/task-pet-settings.png)

## 其他设备的提醒

在接收提醒的电脑上使用 CodexHost 0.72.0 或更高版本。打开本机 Web 管理页，编辑已验证的远程设备，打开「通知本机插件」并保存。每台设备默认关闭，按需逐台开启。

本版声明了 `notifications:subscribe` 权限。接收端 CodexHost 0.50.0 至 0.71.0 只支持本机提醒。更早的宿主无法安装本版，请保留 Task Pet 1.2.8 或先升级宿主。

任务完成、失败、请求审批或提问时，浮窗会显示「远程任务」。点击提醒回到对应的房间或会话，点 × 只关闭这条提醒。「已完成」旁的勾也能清掉这组中已有的远程完成提醒。标签页图标和完成弹窗沿用现有开关。打开「仅显示状态」或「只提醒列表中的主会话」后，远程提醒会清空并暂停，恢复后只接收新提醒。

远程提醒不带会话标题或正文，不计入本机运行和等待数量。每条只反映收到的事件，审批和提问是否仍待处理，请打开原会话查看。插件仅在内存中保留最近 5 分钟的最多 32 条远程提醒，重启后清空。关闭提醒不会修改原会话的已读状态。

## 换一只宠物

![宠物库和 ZIP 导入](assets/task-pet-library.png)

我的来源只保存用户填写的 HTTPS 书签（最多 20 条，不含凭据、查询或片段）。只在主动打开时访问网站。浮窗使用本机回环连接。选择有权使用的 ZIP（最多 16 MiB，含一个 pet.json 和 spritesheetPath 指向的 PNG/WebP 图集，1536 × 1872 或 1536 × 2288）。文件分块送到当前 Host 校验，在内存预览。确认才加入收藏，随后可选择使用。取消不安装。请保留许可证，不要向不可信的远程 Host 发送文件。

## 数据和限制

如果任务宠物一直提示连接中断，请在插件中心停用后重新启用任务宠物。无需卸载。后端遇到未捕获的异常时，会尝试在插件数据目录的 `last-crash.json` 中保留最近一次的时间、异常类别和代码位置。记录仅保存在本机，不包含会话内容或完整错误消息。

- 优先采用宿主已保存的名称和会话树标题。标题缺失时，使用本地 Web 主视图的公开显示名，或从已加载的左栏中按活动会话 ID 补取标题。仅匹配本地会话的标题节点，不读取消息正文，不打开会话，不修改宿主已读状态，不把标题写入插件设置。沿用现有状态同步，不新增定时器。后台最多在内存中保留最近 256 个名称。左栏未加载、宿主更改页面结构或当前界面无法确认归属时，若也没有其他有效标题，仍使用短码。
- 可选的本机识别配置仅保留经核对的会话标识摘要。原生子智能体从卡片、计数和提醒中排除。不按昵称判断。开启保守识别后，缺少身份依据且未在本机主视图或左栏出现的 Codex 任务暂不显示，超出活动明细的提醒也可能被略过。原生身份优先于侧栏。可使用插件数据目录内的本机 Codex 图标，安装包不含该图。
- 完成组左侧的勾也可用 Enter 或空格操作。插件最多保存 256 条完成回执，不改变原会话的已读状态。升级保留设置、收藏和完成回执。旧选择不可用时显示默认水獭。
- 截图中的任务均为示例。反馈问题时请注明系统、插件和宿主版本，遮住真实项目、路径和会话标识。

## 项目来源

Paiven 基于 [dooublemai-boop 的 Pet Companion 1.0.16](https://github.com/dooublemai-boop/codexhost-pet-companion) 维护此衍生项目。沿用 [LGPL-3.0-only](LICENSE)，随包附上其引用的 [GNU GPL v3 全文](COPYING.txt)。水獭及其他组件来源见 [第三方声明](THIRD-PARTY-NOTICES.md)。[参与维护](CONTRIBUTING.md)。

## English

If Task Pet keeps reconnecting, disable and re-enable it in Plugins. On an uncaught exception, the backend keeps one local `last-crash.json` with the timestamp, error category and code locations. It omits session content and error messages.

Find Task Pet in the CodexHost extension center or import the release ZIP. Use either Task Pet or Pet Companion. The floating window needs CodexHost Desktop. Hover to see tasks. Click the otter to pin the panel, click again to close it or right-click for settings. Select a task to return to its chat.

Check the box beside Completed to mark the current group as read without changing chat read states. New arrivals stay visible. Group subtasks with their main chats or use Status only with Task Chimes. The optional main-chat list needs a complete task tree and manually confirmed links. Host metadata can be incomplete, so some reminders may be missed.

Use the offline otter or preview a licensed ZIP before adding it to your collection. Only open sources you trust. The selected host receives the ZIP. Paiven maintains this derivative of Pet Companion by dooublemai-boop under LGPL-3.0-only. See [LGPL v3](LICENSE), the incorporated [GPL v3](COPYING.txt) and the [third-party notices](THIRD-PARTY-NOTICES.md).

### Alerts from other devices

Remote alerts require CodexHost 0.72.0 or later on the receiving computer. In the local Web interface, edit each verified device, turn on “Notify local plugins” and save. This setting is off by default.

This release declares `notifications:subscribe`. Receiving hosts running CodexHost 0.50.0 through 0.71.0 support local alerts only. On earlier hosts, keep Task Pet 1.2.8 or upgrade CodexHost before installing this release.

Completions, failures, approval requests and questions appear as “Remote task.” Click to open the original room or chat, or use × to dismiss that alert. The Completed check also clears the remote completions already in the group. The existing tab icon and completion pop-up switches still apply. Status only and the main-chat allowlist clear and suppress remote alerts. Turning them off resumes new alerts only.

Remote alerts carry no chat title or message content and leave local running and waiting counts unchanged. Open the original chat to check whether a request is still pending. Task Pet keeps up to 32 remote alerts in memory for five minutes or until restart. Dismissing an alert does not mark the chat as read.
