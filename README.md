# Task Pet 1.2.3 · 任务宠物

可选的本机识别配置仅保留经核对的会话标识摘要。原生子智能体从卡片、计数和提醒中排除。不按昵称判断。开启保守识别后，缺少身份依据且未在本机主视图或左栏出现的 Codex 任务暂不显示，超出活动明细的提醒也可能被略过。原生身份优先于侧栏。可使用插件数据目录内的本机 Codex 图标，安装包不含该图。

优先采用宿主已保存的名称和会话树标题。标题缺失时，使用本地 Web 主视图的公开显示名，或从已加载的左栏中按活动会话 ID 补取标题。仅匹配本地会话的标题节点，不读取消息正文，不打开会话，不修改宿主已读状态，不把标题写入插件设置。沿用现有状态同步，不新增定时器。后台最多在内存中保留最近 256 个名称。左栏未加载、宿主更改页面结构或当前界面无法确认归属时，若也没有其他有效标题，仍使用短码。

本地隔离候选。运行卡、已完成列表和弹窗优先显示宿主公开的会话标题。标题暂缺时使用“任务 + 短码”，补名或改名后跟随公开活动和会话树更新。不会读取消息正文或改写会话名称。

点击已完成组左侧的勾，或聚焦后按 Enter、空格，将当时本组已有的完成提醒标为已读。标题和箭头单独展开收起，点击条目仍打开原会话。新到、正在运行及其他类型的提醒保留。写入失败可重试。已读记录仅保存在插件本地设置中，最多保留 256 条完成回执，不修改宿主未读状态。

基于 dooublemai-boop 的 Pet Companion 1.0.16 和本机专注版，由 Paiven 修改。扩展 ID 仍为 pet-companion-focus。沿用旧设置、已读标记和本地收藏。旧选择不可用时回退到 LGPL 默认水獭，不删除收藏或覆写原选择。不要同时启用原版与本版。

搭配 Task Chimes 时建议选择「仅显示状态」。保留运行和等待计数、悬停查看及会话入口，不弹完成卡，不改变 Web 标签页图标。该开关优先，关闭后恢复原偏好。智能分组保留。

「严格一级」仅允许本人确认的本地一级链接，每行一个，确认保存。子孙事件（含失败、审批、提问）、未确认、会话树缺失、90 秒未同步或截断均不主动提醒，可能漏报。原会话内仍可处理请求。0.49.0 无法独立证明所有原生子智能体身份，请勿登记子会话。两个插件的名单各自保存在本机偏好中。

我的来源只保存用户填写的 HTTPS 书签（最多 20 条，不含凭据、查询或片段）。只在主动打开时访问网站。浮窗使用本机回环连接。选择有权使用的 ZIP（最多 16 MiB，含一个 pet.json 和 spritesheetPath 指向的 PNG/WebP 图集，1536 × 1872 或 1536 × 2288）。文件分块送到当前 Host 校验，在内存预览。确认才加入收藏，随后可选择使用。取消不安装。请保留许可证，不要向不可信的远程 Host 发送文件。

## English

Task Pet retains the pet-companion-focus ID and existing data. Status only suppresses cards and favicon alerts. Strict mode uses manually confirmed local root links. Unknown hierarchy stays quiet. Host 0.49.0 cannot independently identify every native child. Use status only alongside Task Chimes.

No built-in markets. HTTPS bookmarks open only on user action. Select a licensed local pet ZIP, preview it, then confirm to import. The selected Host receives the file. See LICENSE and THIRD-PARTY-NOTICES.md. Run npm test and npm run package with existing dependencies.
