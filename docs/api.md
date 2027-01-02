# Web API 与集成约定

除[设备接收接口](ingest.md)外，下列 `/api/` 路径都仅在管理端口可用，默认使用 HTTPS。显式配置 `httpOnly: true` 会明文传输密码、会话和短信，仅限可信隔离内网。两种模式的登录会话不通用。只接收服务器 IP 对应的 Host，不启用跨站访问。使用 UTF-8 JSON；修改请求（包括 DELETE）都带 `Content-Type: application/json`，无参数时传 `{}`。成功状态码 `200`；错误响应为 `{"error":"说明"}`，常见 `400` 格式、`401` 凭据、`403` 来源、`404` 不存在、`409` 冲突、`413` 超限、`429` 频率过高。

| 方法与路径 | 请求或结果 |
| --- | --- |
| `POST /api/login` | `{"username":"admin","password":"管理员密码","rememberDays":0}` → `{"ok":true}`，会话 Cookie 设置 HttpOnly、SameSite=Strict，HTTPS 另设 Secure；兼容仅传 `password`。`rememberDays` 可为 `0`（默认 12 小时，重启失效）、`7` 或 `30`（天，可跨重启）。同一 IP 每分钟 10 次登录尝试。 |
| `POST /api/signin` | 仅同源网页登录，例外使用 `application/x-www-form-urlencoded`。传 `username=admin`、`password`、`rememberDays`，可选 `demo=1` 或 `lite=1`。303 跳转本站首页、演示页或兼容版，失败带 `signin=invalid` 或 `signin=busy`。 |
| `GET /api/lite` | `/lite` 跳转到此处。返回不缓存的兼容版 HTML。未登录显示表单；登录后显示正式设备，支持编辑页、收件箱和话费流量。GET 页面不包含设备密钥。 |
| `POST /api/lite` | 已登录的同源 HTML 表单，使用 `application/x-www-form-urlencoded`。支持添加、编辑设备及 SIM、打开单台设备的 Webhook 示例、校验补录原密钥和退出。密钥不放进 URL。 |
| `POST /api/logout` | 撤销当前会话，清除对应 Cookie。 |
| `POST /api/password` | 仅正式后台，`{currentPassword,newPassword}`，验证当前密码后设置 12–256 字符的新密码，撤销所有会话。错误旧密码返回 403，配置已被外部修改则返回 409，均不写入。 |
| `GET /api/summary` | 全局 `total`、`today`、`unread`、`starred`、`categories`、`parcels`、`recentParcels`、`devices`、`cards`、`mqtt`、`notify`、`httpPush`（仅投递统计）、`settings`、`timezone`。 |
| `GET /api/messages` | 分页筛选，返回 `{total,items}`，接收时间倒序、同时间按本机 ID 倒序。 |
| `GET /api/messages/:id` | 单条已入库短信的当前详情，删除后返回 404。查看不改变已读状态。 |
| `GET /api/events` | SSE；`data: changed` 仅表示需重新拉取，注释帧为心跳。 |
| `PATCH /api/messages/:id` | `{"isRead":true,"starred":false}`，可只传其中一项。 |
| `DELETE /api/messages/:id` | 不可撤销。不会删除已生成的备份、导出和外部会话副本。 |
| `POST /api/read-all` | `{"filters":{"category":"telecom"}}`，作用于所有匹配分页；空对象 `{"filters":{}}` 表示全部。 |
| `GET /api/export.csv`、`GET /api/export.xlsx` | 导出当前筛选全部分页，含原文。优先 XLSX（所有单元格按文本写入）；CSV 对常见公式前缀加单引号，导入时仍请关闭公式执行。 |
| `GET /api/backup` | SQLite 一致性备份，含原文、未完成分段、设备鉴权摘要与设备密钥加密副本、登记的手机号、偏好和投递队列；不含密钥保护文件、管理员口令、TLS 私钥、微信令牌或 Webhook 推送地址与密钥。 |
| `POST /api/devices` | `{"id":"lte1","name":"网关一","sims":[{"sim":"sim1","phone":"13800000001"},{"sim":"sim2","phone":"13800000002"}]}` → `{id,token}`。设备 ID 创建后不可变，可省略 `sims`。 |
| `PATCH /api/devices/:id` | 部分更新 `name`、`enabled`、`mapping`、`sims`；映射和 SIM 列表分别整体替换，未提供的字段不变。禁用后保留历史。 |
| `DELETE /api/devices/:id` | 仅正式管理端。提交 `{confirm:true,deleteRevision}`，版本取自 `summary.devices` 对应项。配置或密钥变化返回 409，不存在返回 404。成功返回 `{ok:true}`，撤销接收密钥，移除 SIM 登记、映射、未拼完分段及待推送任务，不修改独立发送线路。 |
| `PUT /api/devices/:id/sims` | `{sims,simRevision}`：只替换这台设备的 SIM 列表，`[]` 清空登记。建议提交 `summary.devices` 中对应的 `simRevision`，版本不符返回 409。 |
| `POST /api/devices/:id/webhook-key` | 正式管理端用 `{}` 查询单台设备的 `{token}`，没有可解密的副本时为 `null`。用 `{token:原密钥}` 校验并加密补录，错误不会更改原密钥。不用于演示、MCP 或设备上报。 |
| `POST /api/devices/:id/rotate` | 返回 `{id,token}`，旧密钥立即失效，并同步替换加密副本。 |
| `PUT /api/settings` | 替换[微信通知规则](notifications.md)，未提供字段恢复默认值。凭据必须由服务端管理员另行设置。 |
| `PUT /api/rules` | 保存 `{"rules":[{"label":"预约号","pattern":"预约号：(\\d+)","enabled":true}]}`。覆盖整个列表，空数组清空自定义规则。`GET /api/summary` 返回 `rules` 和 `mcpOriginal`。 |

删除设备不删除短信。`summary.devices`、`summary.cards` 和 `sms_devices` 不再列出已删除设备或其卡槽。`summary.archivedCards` 仅返回历史筛选所需的 `{deviceId,sim}`。历史查询、统计及导出仍包含原短信。有短信引用的设备 ID 保留，重复创建返回 409；没有历史短信时可复用 ID，但须使用新密钥。

短信筛选参数：`q`（发件人或正文包含，最长 128）、`deviceId`、`sim`、`from` / `to`（`YYYY-MM-DD`，按服务时区含当天）、`category`（`telecom/parcel/otp/bank/ad/risk/other`）、`unread=1`、`starred=1`。只有分页接口使用 `limit`（1–100，默认 30）与 `offset`（从 0 开始）。设备接收接口每来源 IP 每分钟 120 次。

短信字段：`id, deviceId, sim, sender, content, receivedAt, category, balance, dataMB, pickupCode, courier, risk, isRead, starred`。时间为 Unix 毫秒；`isRead` 与 `starred` 在响应中是 0 或 1。未提取的字段为 `null`。每个卡片的 `balanceAt` 和 `dataAt` 可能不同，不能用 `lastSeen` 代替它们。不要将 Web 登录口令或管理 Cookie 发给模型、4G 模块、其他 HTTP 服务或公开脚本。

第三方 AI 客户端请使用 [MCP](mcp.md)，不是此管理 API。`sms_balance` 在筛选范围内按设备和 SIM 返回每项最新值；如果要看每次通知，改用 `sms_list` 且 `category=telecom`。`sms_search` 按服务端的原文或脱敏设置搜索。请使用 `sms_devices` 返回值过滤。

每台设备最多登记 32 张卡，`sim` 为 1–64 字符的卡槽标识。`phone` 可留空，支持 11 位大陆手机号（可带 `+86`）及带 `+` 的国际号码；同一设备的卡槽和非空号码不可重复。`summary.devices[].sims` 是当前登记，`summary.cards` 还包含有历史短信的卡槽。修改登记不改写历史、不影响未登记卡槽收件，也不自动更新发送线路。登记的号码不追加到 MCP 查询或短信导出中。

短信查询、导出、卡片和统计的 `sim` 按[卡槽匹配规则](ingest.md#卡槽匹配)返回当前登记名，无法匹配时保留原值。指定 `deviceId` 后，`sim` 筛选接受该设备的唯一同号别名；不指定设备时只按返回的卡名精确筛选。批量已读使用相同规则。

## 接收设置

| 方法与路径 | 说明 |
| --- | --- |
| `GET /api/receive` | 返回 `revision`、`adminPort`、`httpOnly`、接收设置、MQTT `status` 与最近 100 条 `logs`。不返回保存的 MQTT 密码。`httpOnly` 为真时，`httpsEnabled` 固定为假，`httpsPort` 保持为 `adminPort`，`httpPort` 可等于 `adminPort` 或指定独立端口。 |
| `PUT /api/receive` | 携带当前 `revision`、`httpsEnabled`、`httpsPort`、`httpEnabled`、`httpPort`、`allowGet`、`allowPost`、`mqtt`，返回更新后的配置视图。开启明文 HTTP 或 MQTT 时要求 `confirmPlain: true`。旧版本或端口被占用返回 409。 |
| `POST /api/receive/test` | `{mqtt}`：临时连接 MQTT 5，验证订阅后断开；每 IP 每分钟最多 10 次。 |
| `POST /api/receive/preview` | `{deviceId,format,payload,mapping}`：`format` 取 `json/form/text/get/mqtt`，`payload` 为字符串，映射可省略。返回 `{message,category,fields}`，不验证设备密钥、不访问输入网址、不入库。 |
| `PUT /api/receive/mapping` | `{deviceId,mapping}`：只替换指定设备的映射，传空对象恢复默认别名。 |

`mqtt` 字段包括 `enabled,host,port,username,topicPrefix`。读取时 `passwordSet` 表示是否保存过密码。写入时省略 `password` 保留，传空字符串明确清除；修改主机、端口或用户名不能复用旧密码。[接入方式和端口限制](ingest.md)

## Webhook 推送

正式管理员专用，演示模式不可用。以下是管理接口，向目标服务实际发送的请求见 [Webhook 推送协议](webhook-push.md)。

| 方法与路径 | 说明 |
| --- | --- |
| `GET /api/push` | 返回 `{revision,maxChannels,channels,status}`。每个通道含 `id,type,name,enabled,configured,origin,status` 和下方类型专属的展示字段，不返回路径、查询串或密钥。 |
| `POST /api/push` | 新增 `{revision,name,enabled,type?,confirmContent?,confirmPlain?}` 和下方类型专属字段。名称 1–40 字符，名称和目标不能重复，合计最多 16 个。 |
| `PUT /api/push` | 编辑 `{revision,id,enabled,name?,type?,confirmContent?,confirmPlain?}` 和可选的类型专属字段。`type` 不能更改，省略字段默认沿用。 |
| `DELETE /api/push` | `{revision,id}`，删除指定通道及其投递任务和统计，不删除短信。 |
| `POST /api/push/test` | `{revision,id}`，明文 HTTP 需另传 `confirmPlain:true`。只对该通道的已保存地址发送模拟数据，返回 `{ok,statusCode,error}`，无 HTTP 响应时 `statusCode:null`。每 IP 每分钟最多 10 次。 |

- `webhook`（新增时默认）：`url,headerName?,headerValue?`；仅地址、头名均未变时沿用头值，传空字符串清除。展示 `headerName,headerSet`。
- `wecom`：`url` 为完整的 `https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=KEY`，不接受额外参数、自定义请求头或其他平台凭据。查询只显示 `origin`，编辑省略 `url` 沿用原地址。测试和正式投递均要求 HTTP 2xx 且 `errcode` 为数字 `0`。[企业微信群机器人说明](webhook-push.md#企业微信群机器人)
- `pushplus`：`token,topic?`，不允许指定 URL；空 `topic` 为个人，按 Token 和群组组合去重。展示 `tokenSet,topic`。
- `feishu`：`url,secret?,keyword?`，仅限飞书官方 v2 群机器人地址；换址不沿用密钥，传空字符串清除签名或关键词。展示 `secretSet,keyword`。

Token 和签名密钥最多 512 个可见非空格 ASCII 字符，群组编码和关键词最多 64 字符。新增、编辑、删除均返回更新后的整个配置视图。保存为启用状态须 `confirmContent:true`，HTTP 明文另须 `confirmPlain:true`。保存和测试均以列表 `revision` 防止误用其他标签页修改后的设置，版本不符返回 409。管理接口的 `id` 是通道标识，并非推送 JSON 里的短信事件 ID。仅单个通用 Webhook 兼容 v0.11 无 ID 编辑与测试。判断平台测试结果请使用 `ok`，不要仅看 HTTP 状态码。

单通道统计含 `sent,failed,pending,lastAt,lastCode,lastError`，时间为 Unix 毫秒。顶层 `status` 及 `summary.httpPush` 统计所有通道的投递次数（不是去重短信条数），另含 `channels` 数组，每项仅含通道 `id` 与上述统计，不带名称、网址或请求头。

## MCP 客户端授权

以下接口仅在管理端口的正式登录会话中使用，不提供给演示页。授权时间、到期时间和最近访问均为 Unix 毫秒；`scope` 为 `read`（8 个查询工具）或 `full`（另含 `sms_send`）。授权不会变更短信发送总开关。

| 方法与路径 | 说明 |
| --- | --- |
| `GET /api/mcp` | 未启用时 `{enabled:false}`。启用后返回 `url,httpOnly,fingerprint,sendEnabled,now,pair,clients` 等；`pair` 为 `null` 或 `{id,name,scope,expiresAt}`。客户端列表仅含 `id,name,scope,legacy,createdAt,lastSeen,ip`。`legacy` 表示内置共享凭据。不会返回长期令牌、令牌摘要或短码。 |
| `POST /api/mcp/pair` | `{name,scope,password,autoGrant:true}`，HTTP 另需 `confirmPlain:true`。名称 1–40 字且不能重复。旧版页面未声明自动授权时返回 409，需刷新。返回 `{pair,code,prompt}`；8 位短码和包含短码的提示词仅返回这一次。 |
| `POST /api/mcp/cancel` | `{id}`，取消未兑换的邀请。已兑换请使用撤销接口。 |
| `POST /api/mcp/revoke` | `{id}`，撤销单个独立授权，后续 MCP 请求返回 401。 |
| `POST /api/mcp/rotate` | `{id,password}`，仅用于轮换对应的共享凭据，所有共用该凭据的连接必须更新。 |

**独立 MCP 端口**的 `POST /pair/redeem` 用于一次性自动授权（不是 MCP 工具）。只接受 `application/json`，请求体上限 1 KiB，禁用查询串，每 IP 每分钟最多 10 次。使用[配对程序](mcp.md#一次性配对)，不要让 AI 手工调用接口打印响应。

传 `{code}`，`code` 为 8 位数字字符串，保留前导零。自生成起 6 分钟内有效，累计 5 次错误即失效。首次成功兑换立即消费短码并返回 `{scope,token}`，名称和权限只取自管理员创建的邀请。无效、已使用或过期返回 403。不得记录或展示响应；使用 `Authorization: Bearer <token>` 连接同源 `/mcp`，不使用管理员 Cookie。

v0.10.0 起移除旧的 `/pair/claim`、`/pair/poll` 和 `/api/mcp/approve`，不再轮询或二次确认。已发放的长期凭据需单独撤销。配对信息和客户端授权不在网页 SQLite 备份中。

## 短信发送设置

| 方法与路径 | 说明 |
| --- | --- |
| `GET /api/send` | 管理员读取 `{enabled,revision,routes,logs}`，线路只返回 `keySet`，不返回密钥。最近 100 条日志含脱敏号码、卡槽、时间、记录 ID 和状态。 |
| `PUT /api/send` | 提交当前 `revision`、`enabled`、完整 `routes` 数组。开启时要求 `confirmDirect:true`，启用明文线路还需 `confirmPlain:true`。返回更新后的设置。 |
| `POST /api/send/preview` | `{route,to,text}` → `{url,headers,body}`。只校验并预览，不接入网关、不写入发送日志，不需要真实密钥。 |

`route` 包含 `name,enabled,from,slot,url,auth,template,success`；`template` 是 JSON 文本。创建时不传 `id`，更新时沿用原 ID；省略 `key` 保留原密钥，修改地址或鉴权方式后须重新提供，选择 `none` 则清除。详见[网关配置与 MCP 直发](send.md)。Web 管理接口不提供实际下发端点。

## 演示收件箱

访问 `/?demo=1`，沿用管理员登录和退出接口。其他请求按路径选择数据库，不会将同一浏览器的正式标签页切换到演示模式。只有以下接口支持 `/api/demo/` 前缀：

- `GET summary`（返回 `demo: true`）、`GET messages`、`GET messages/:id`、`GET export.csv`、`GET export.xlsx`，筛选方式同正式收件箱。
- `PATCH messages/:id`、`DELETE messages/:id`、`POST read-all`、`PUT rules` 只操作内存样例。
- `PUT devices/:id/sims` 只更改演示设备的卡槽和虚构手机号。
- 上述 `receive` 系列接口均可在演示前缀使用，只操作内存中的演示设置和映射，MQTT 测试只校验参数并返回 `simulated: true`。
- `GET send`、`PUT send` 和 `POST send/preview` 使用独立演示线路，不会启用正式发送或访问网关。
- `POST /api/demo/reset`，JSON 请求体 `{}`，恢复 [48 条样例](../examples/sms.json) 与 4 条预设规则。演示状态由整个进程共享，重启后同样恢复初始状态。

演示接口不提供外部上报、创建设备、重置密钥、通知设置、备份或事件流。它不是匿名访客模式，不要为分享演示而提供管理员密码。

## 自定义提取规则

登录后选择 **收件箱 → 提取规则 → 添加规则**。例如，将名称设为“预约编号”，正则框填写 `预约编号[：:]?\s*([A-Z0-9-]+)`，测试内容填 `预约编号：AB-0028`，点击“测试匹配”，预览应为 `AB-0028`。保存后，手机和电脑在新旧短信上均可使用。点击提取出的字段只复制值，不含字段名称；话费和流量包含单位。点击正文可查看整条消息、复制发件人或全文。剪贴板可能被系统同步，请妥善使用。

- 采用浏览器 JavaScript 正则（`giu`，全局、忽略大小写、Unicode），表达式不加首尾斜杠。提取第一捕获组；无捕获组则取整体。每条短信每项最多 3 个不同结果，空串及超过 256 字符的匹配会被忽略；不自动打开链接。
- 至多 12 条规则，每条名称 1–16 字符、表达式 1–200 字符。规则本身存入服务器数据库，测试文本不上传。匹配运行于独立 Web Worker，单条规则在当前页超时会跳过，不影响服务端入库。自定义结果不会被写回短信、MCP 或微信通知。
