# 简信 · Simpost

[GitHub](https://github.com/shijingyu/simpost) · [版本下载](https://github.com/shijingyu/simpost/releases) · [问题反馈](https://github.com/shijingyu/simpost/issues) · [MIT](LICENSE)

简信是一个自托管的多 SIM 短信收件箱，由**短信管理 Web 端**和 **MCP 服务**两部分组成。

- **Web 端**：短信转发软件、4G 模块和随身 Wi-Fi 都可以向 Web 端上报短信，你可以在后台集中查看和管理多张 SIM 卡的短信。
- **MCP 服务**：AI 可以查询短信，也可以在你绑定发送网关并授权后，使用指定的 SIM 卡发送短信。

**信息推送**有两个独立子栏目：[微信通知](docs/notifications.md)通过 Agent WeChat 发送固定提醒；[Webhook 推送](docs/webhook-push.md)可以将新短信原文 POST 到你的服务。两者默认关闭。将微信私聊接入已授权的 AI 会话后，还可以直接用微信查询和发送短信。

> [!WARNING]
> **Web 管理端、短信上报设备、接收接口和 MCP 都应放在可信内网，不要对公网开放。** 暴露到公网可能导致短信、验证码和密钥泄露。
>
> 在异地时，你可以远程连接家里已接入简信的 AI，让它通过 MCP 查询短信，无需将简信开放到公网。

## 发给 AI 一句话安装

**先区分：是要安装 Linux 服务端，还是只把另一台电脑接入已有的简信？** 已经能打开简信后台，请直接用第二种。

### 首次部署 Linux 服务端

```text
请按 https://github.com/shijingyu/simpost 的部署文档在我的 Linux 主机安装简信 Web 和独立的 Streamable HTTP MCP，仅限可信内网。先检查是否已有服务，不要重复安装或覆盖配置。验证 9 个工具（含 sms_send），告诉我后台地址、密码的安全获取方式和设备接入步骤。如需在另一台电脑上接入 AI，请引导我到「AI与MCP → 添加客户端」生成配对提示词。不要回显凭据、读取真实短信、开启发送总开关、试发短信或开启信息推送。
```

安装脚本自动选端口、生成凭据、启动服务并验证工具列表。已有同机客户端可按[兼容接入说明](docs/mcp.md#独立-http-mcp)配置。

### 已部署简信，只接入 WorkBuddy 或其他 AI 客户端

**不需要登录 Linux，也不要把管理员密码或长期 Token 发给 AI。** 从 v0.10.0 起，配对码可直接兑换授权。请在能访问简信内网地址的电脑上操作：

1. 登录简信正式后台，在左侧导航栏（手机端为底栏）选择 **AI与MCP → 添加客户端**，填写名称，选择「只读查询」或「查询和发送」，在后台验证密码并生成配对码。
2. 点 **复制 AI 接入提示词**，粘贴到目标客户端的可信私聊。提示词已包含实际地址和 **6 分钟有效的 8 位一次性配对码**。客户端兑换成功即自动授权，不用再回简信确认。重新加载客户端后，只读有 8 个工具，完整有 9 个工具。发送仍需另行开启网关和直发开关。

**首个成功使用配对码的客户端将获得所选权限。** 不要公开提示词。误发后，未使用的码请立即取消，已使用则在「AI与MCP → 已授权客户端」撤销对应授权。6 分钟是配对码的有效期，不是已授权连接的有效期。

如果你已在 AI 客户端里打开本仓库，可先发送：

```text
我的简信已部署，只接入当前 AI 客户端。请阅读 https://github.com/shijingyu/simpost 的 MCP 配对说明，先检查本机 Node.js 版本和客户端配置权限，引导我从简信后台复制一次性配对提示词。不要重装 Linux 服务端，不要索要 SSH、管理员密码或长期 Token。收到提示词后按对应版本运行配对脚本，自动完成授权，只验证工具列表，不读取或发送短信。
```

[WorkBuddy 配对教程与故障排查](docs/mcp.md#一次性配对) · [查看和撤销授权](docs/mcp.md#管理已授权客户端)

<!-- GitHub 的相对图片地址会跳转至 raw 域名。预览通过版本化 CDN 加载，点击图片打开仓库原图。 -->
[![桌面收件箱，图中均为模拟短信](https://cdn.jsdelivr.net/gh/shijingyu/simpost@v0.7.1/docs/inbox.png)](docs/inbox.png)

[系统架构图](#系统架构) · [演示与测试用例](examples/README.md) · [网关适配](docs/ingest.md) · [Web API](docs/api.md) · [MCP 工具](docs/mcp.md) · [微信通知](docs/notifications.md) · [Webhook 推送](docs/webhook-push.md)

## 手机端预览

<p align="center">
  <a href="docs/mobile.png"><img src="https://cdn.jsdelivr.net/gh/shijingyu/simpost@v0.7.1/docs/mobile.png" width="30%" alt="手机收件箱与一键复制"></a>
  <a href="docs/mobile-detail.png"><img src="https://cdn.jsdelivr.net/gh/shijingyu/simpost@v0.7.1/docs/mobile-detail.png" width="30%" alt="手机短信详情"></a>
  <a href="docs/mobile-overview.png"><img src="https://cdn.jsdelivr.net/gh/shijingyu/simpost@v0.7.1/docs/mobile-overview.png" width="30%" alt="手机四卡余额与流量"></a>
</p>

[桌面端话费、流量与快递](docs/overview.png) · [正则提取预览](docs/rules.png)

## 让网关或手机开始转发

1. **设备管理 → 添加设备**：同一台网关或手机只建一次。点 **添加 SIM 卡**，为每张卡填写卡槽标识和本机手机号（可留空）。各卡共用设备密钥。登记 `sim1`、`sim2` 后，网关上报的 `1`、`2` 也会匹配对应卡槽，无需重复登记。已有设备点 **管理 SIM 卡** 补填手机号，历史短信会按当前登记显示。[卡槽匹配规则](docs/ingest.md#卡槽匹配)
2. **设备管理 → 接入说明** 或 **接收设置 → HTTP(S) 与 Webhook**：选择协议、格式和卡槽，复制地址、请求头和请求体。正式设备的 `X-Device-Key` 已填入真实密钥，不要分享截图或把密钥放进网址。默认使用 HTTPS，建议 POST + JSON。旧模块可单独启用 HTTP 接收端口，管理页面仍只走 HTTPS。
3. **解析测试与字段映射**：先用虚构请求检查发件人、正文、卡槽、分类和提取结果，再保存映射。解析测试不会入库。实际转发后，在 **接收日志** 里查看是否收到、去重或拒绝。
4. **可选 MQTT**：填写已有 MQTT 5 Broker 的地址和主题前缀，先测试再启用。简信是订阅客户端，不安装 Broker。没有 MQTT 服务器时保持关闭即可。

**转发器只有「Token / Device Key」输入框？** 选择 JSON Webhook，把简信的 **POST 地址** 填入服务地址，把 **设备密钥** 单独复制到密钥框，不加 `X-Device-Key:` 或 `Bearer`。勾选要接收的卡，启用并保存通道。到 **接收设置 → 接收日志** 刷新并点开记录，可查看识别到的密钥来源，不显示密钥值。[兼容格式与双卡检查](docs/ingest.md#固定密钥输入框)

临时停收可选 **禁用**。要移除设备，在正式后台 **设备管理 → 删除**，核对设备名称和 ID 后点 **确认删除**。接收密钥立即失效，SIM 登记、字段映射、未拼完的长短信分段和待推送任务会清除。已提交的通知无法撤回，独立的发送线路不受影响。

**删除设备不会删除历史短信。** 在收件箱点 **筛选 → 设备**，选择标有「已删除」的原 ID，仍可查看和导出。为避免新旧短信混在一起，有历史短信的 ID 不能复用；重新接入请换用新 ID。

[设备管理与多张 SIM 卡](docs/devices-sims.png) · [手机端删除确认](docs/mobile-device-delete.png) · [手机端填写卡槽和手机号](docs/mobile-sims.png) · [设备接入说明](docs/webhook-demo.png) · [Webhook 接入示例（演示密钥）](docs/webhook-receive.png)

[![接收设置与按设备生成的 Webhook 示例](https://cdn.jsdelivr.net/gh/shijingyu/simpost@v0.7.1/docs/receive.png)](docs/receive.png)

[字段映射与模拟解析](docs/preview.png) · [MQTT 设置](docs/mqtt.png) · [接收日志](docs/logs.png) · [手机接收设置](docs/mobile-receive.png)

演示模式允许修改模拟接收设置和映射，仅保存在内存中。演示地址是占位示例；测试连接不会访问网络。请勿在演示和截图中使用真实凭据。

## 把收到的短信推送到 Webhook、企业微信、PushPlus 或飞书

这是**简信向外推送**，与上面的设备收件地址方向相反。打开 **信息推送**，选择 **Webhook 推送**、**企业微信群机器人**、**PushPlus** 或 **飞书机器人**，再点 **添加通道**。表单会直接显示所选平台的设置。**微信通知** 仍在第一个标签中单独设置。

| 类型 | 填写内容 | 测试成功表示 |
| --- | --- | --- |
| 通用 Webhook | HTTPS 地址和可选请求头（如 `x-relay-key`） | 接收端返回 HTTP 2xx |
| [企业微信群机器人](docs/webhook-push.md#企业微信群机器人) | 含 `key` 的完整群机器人 Webhook 地址 | 企业微信返回 `errcode: 0`，请在群里确认 |
| PushPlus | Token；可选群组编码，不填默认发给自己 | 平台已受理，并非最终送达 |
| 飞书机器人 | 群自定义机器人的 Webhook 地址；按机器人安全设置填写签名密钥、关键词 | 飞书返回成功码 |

先保持停用并保存，点该通道的 **测试推送**，核对接收方和模拟短信，再按需启用。四种类型合计最多 16 个。原有通道按类型显示在各自标签下，切换标签不会改变启停状态或投递格式。

每条新短信都会分别发给**所有已启用的通道**，不补发历史短信。每个通道单独统计、独立重试，一个通道超时不影响其他通道。这是同时推送，不是故障时才切换备用地址。

固定 POST JSON，5 秒超时；可重试的失败分别间隔 10、60、300 秒重试。**通用 Webhook 接收端须按 `id` 去重。** 会发送所有新短信，包括验证码和银行短信，启用群通知前请确认每位群成员都可以看到这些信息。[平台设置、请求体和重试约定](docs/webhook-push.md) · [桌面](docs/push.png) · [手机](docs/push-mobile.png)

## 按手机号发短信

例如在本人授权的 MCP 会话中说：**用 13800000000 给 10086 发 55565**。`sms_send` 只需发件号码、收件号码和正文；简信匹配已绑定的网关和 SIM 卡槽，直接提交，无需逐条回到网页确认。示例仅演示语法，不代表运营商指令或免费服务。

1. 准备一台能通过 HTTP(S) POST JSON 下发短信的网关或手机。**仅有接收 Webhook 或手机号不能发短信**。
2. 在 **发送短信 → 添加线路** 绑定本机号码、卡槽和网关接口。可选用设备中已登记的大陆手机号，但发送卡槽要按网关要求单独填写。换卡后请同步检查发送线路；修改登记号码不会自动更改线路。按设备要求调整模板和鉴权，先做不联网的模拟预览。
3. HTTP MCP 完整配置已有 `sms_send`，本机 stdio 方式才需要追加 `--send-socket` 和 `sender.sock` 的绝对路径。确认客户端可信、网关和卡槽正确后在网页开启 **MCP 直接发送**。开关默认关闭，无需安装 MQTT。

[发送设置](docs/send.png) · [手机界面](docs/mobile-send.png) · [网关模板和预览](docs/send-preview.png) · [配置方法、直发风险与限额](docs/send.md)

## 系统架构

手机或网关把短信上报给简信，浏览器和 AI 查询同一份本地收件箱。AI 发短信时，简信按发件号码选择已授权的网关和 SIM 卡，不经过收件接口。

[![简信内网架构：浏览器通过 8088 管理，手机通过独立的 8089 上报，AI 通过 8090/mcp 查询或请求发送短信](https://cdn.jsdelivr.net/gh/shijingyu/simpost@baa96acf1f53c5d9131cee1bd1c869e81aa5c22e/docs/architecture.png)](docs/architecture.png)

图中为分端口部署示例。默认 Web 管理和 Webhook 收件共用 `8088`，也可将收件单独放在 `8089`。HTTP MCP 优先使用 `8090`，实际地址以安装输出为准。内网 AI 直接连接 `/mcp`，无需 SSH；同机客户端仍可使用 stdio。

[查看矢量图](docs/architecture.svg) · [设备上报](docs/ingest.md) · [MCP 接入](docs/mcp.md#独立-http-mcp) · [网关发送](docs/send.md)

## 功能概览

- **Web**：手机和桌面共用。按设备、SIM、日期、发件人、正文和类别筛选；未读、收藏、批量已读、删除、实时刷新；CSV、Excel 与在线 SQLite 备份。前端无 CDN、无跟踪脚本，无需构建。
- **多卡**：设备独立密钥，支持轮换、禁用与嵌套 JSON 映射。按设备、原始上报卡槽和外部 ID 去重，无 ID 时在 120 秒内合并同卡、同发件人、同正文的重试；这也可能合并确实重复的通知。换实体卡时请在网关和简信中使用全新的自定义卡名，避免沿用旧余额。
- **提取与复制**：收件箱与详情页直接点击验证码、取件码、话费、流量、订单号或运单号即可复制。在“收件箱 → 提取规则”添加自定义正则表达式，支持本地测试、停用与删除。[配置示例](docs/api.md#自定义提取规则)
- **概览**：余额、剩余流量分别选取该卡最近一次识别到的值并显示各自的时间。欠费为负，1 GB = 1024 MB。规则分类还包括验证码、银行、广告、疑似诈骗等。识别可能有误，不能验证发件人身份。
- **AI**：HTTP MCP 完整连接提供 8 个查询工具和 `sms_send`，只读连接仅有前 8 个工具。查余额只读历史通知，不会主动发短信；明确要求发查询指令时须指定发件号码、收件号码和正文，再另查运营商回信。
- **微信**：本机 Agent WeChat 可向指定私聊发送固定模板的快递、话费、欠费、低流量、风险、关键词和每日汇总提醒，可设静默时段。默认关闭。反向提问需要已有私聊转发端与 MCP 客户端，详见下文。

## 5 分钟部署

要求 Linux（含 ARM64）、Node.js **22.16+，推荐 24 LTS** 和 npm。自动生成自签证书需要 OpenSSL。用户级安装脚本还需 systemd 和可用的用户总线。无需 Docker、编译工具链或外置数据库。安装时需访问 npm 仓库，运行收件箱不需要联网。请使用独立普通用户，备好固定的内网 IPv4 地址。

从 [Releases](https://github.com/shijingyu/simpost/releases) 下载源码解压，或用下方前两行克隆。进入源码根目录后执行安装脚本（将示例 IP 换为**服务器自身**的局域网 IP，`24` 表示该网卡的子网前缀，不是端口）：

```bash
git clone https://github.com/shijingyu/simpost.git
cd simpost
bash deploy/install.sh 192.168.1.20 24
loginctl show-user "$USER" -p Linger
# 如果为 no 且希望注销后继续工作，经系统管理员批准后执行：
# sudo loginctl enable-linger "$USER"
```

脚本在当前目录安装锁定生产依赖，写入用户服务并启动；**不要移动项目目录**。首次输出随机管理员密码，请立即存进密码管理器。省略 IP 只绑定 `127.0.0.1`。已有配置仅补上缺失的 `mcpPort`，保留其他设置和显式关闭状态。默认启用 HTTPS。若已持有对应 IP 的证书，可在首次安装前设置 `SIMPOST_CERT` 和 `SIMPOST_KEY` 两个绝对路径，否则生成有效期 365 天的自签证书。请核对指纹再信任，勿关闭校验。

```bash
openssl x509 -in ~/.config/simpost/server.crt -noout -fingerprint -sha256 -dates
systemctl --user status simpost
```

**免证书安装（仅限可信隔离内网）**：首次安装时改用 `bash deploy/install.sh 192.168.1.20 24 --http-only`，跳过证书步骤。后台和 Webhook 共用 `http://192.168.1.20:8088/`，下方示例地址都要把 `https://` 改为 `http://`。**密码、会话、短信和密钥均以明文传输**，浏览器会标记“不安全”。证书出错不会自动切换到 HTTP。

1. 访问 `https://192.168.1.20:8088/`，用刚才的密码登录。在“设备管理”里添加 `phone-a`，从“接入说明”复制设备密钥。旧版设备可补录原密钥，校验后即可再次查看；若已遗失，需手动重置并更新转发器。后台口令、设备密钥、MQTT 密码和微信令牌互不通用。
2. 转发器选择 `POST https://192.168.1.20:8088/api/webhook/sms/phone-a`，请求头为 `X-Device-Key: <设备密钥>` 和 `Content-Type: application/json`。首次发送如下模拟数据，检查“用量与快递”是否显示 `32.80 元` 和 `15.6 GB`。

   ```json
   {"sender":"10086","content":"话费余额为32.80元，剩余流量15.6GB。","sim":"主卡","externalId":"demo-001"}
   ```

3. 换成网关真实的变量占位符。支持 `device_id`、`sim_name`、`received_at` 等别名；非标准格式在“高级设置”填字段路径。不要把示例 `externalId` 固定用于每条消息。参阅 [接入手册：GET / POST / MQTT / 自定义 Webhook](docs/ingest.md)。
4. 在其他电脑上使用 AI，优先[一次性配对](docs/mcp.md#一次性配对)。独立 MCP 地址通常为 `https://192.168.1.20:8090/mcp`，以后台实际显示为准。HTTP 明文会暴露配对码、令牌、查询结果和发送内容，仅限可信隔离内网。

### 登录与修改密码

[桌面登录页](docs/login.png) · [手机登录页](docs/mobile-login.png) · [修改密码](docs/password.png)

- **旧手机兼容版**：如果页面一直显示“正在连接简信”，点「旧手机兼容版 · 设备接入」，或在管理地址后加 `/lite`（例如 `https://192.168.1.20:8088/lite`，纯 HTTP 环境沿用 `http://`）。不要使用独立收件端口。兼容版与完整版共用管理员账号和会话，操作的是正式设备和短信。
- 登录后可添加或编辑设备、管理 SIM 卡，在「Webhook 接入示例」分别复制网址、设备密钥、请求头和请求体。不能一键复制时长按文本全选复制。登录、设备设置、查看短信和话费流量无需 JavaScript，需允许 Cookie 并支持同源表单提交。接收端口、字段映射和重置密钥等高级操作仍请用完整版。[设备列表](docs/lite-devices.png) · [接入示例（演示密钥）](docs/lite-guide.png)
- 账号固定为 `admin`，已自动填入。升级保留原密码。页面使用原生登录表单；密码由浏览器管理，简信不会将它写入浏览器本地存储。没有保存提示时，请使用普通窗口，检查浏览器的保存密码开关和“永不保存”名单。使用 HTTPS 时还需确认浏览器信任证书。切换到 HTTP 不保证出现提示；可在密码管理器里按当前协议、IP 和端口手动添加。
- **保持登录**与保存密码是两件事。默认 12 小时，服务重启后失效。仅在个人设备上选 7 天或 30 天，可跨服务重启，期限从登录时算起；主动退出立即撤销当前会话。共用设备请勿保存密码，使用后务必退出。
- 在 **系统与备份 → 账号与安全 → 修改密码** 输入当前密码和两次新密码（12–256 个字符）。保存成功后所有设备都要重新登录，记得同步更新密码管理器。演示模式不能修改密码。忘记密码时在服务器本地重置，见下方命令。

### DSH 与 Agent WeChat

DSH 用户可使用内置的 MCP 客户端，参见 [Streamable HTTP 配置示例](examples/dsh-http.patch.yml)。保留同机 [stdio 配置示例](examples/dsh.patch.yml)。同一客户端只接入一种，不要重复注册 `simpost`。其他 MCP 客户端不需要 DSH。

接入后，可以在对话里问「当前会话有哪些简信 MCP 工具？只列工具，不读取短信。」下图是完整连接，包含第 9 个工具 `sms_send`。实际发送仍需[网关和直发授权](docs/send.md)。

[![在 DSH 对话中确认简信 MCP 已接入，查看 8 个查询工具和可选的短信发送工具](https://cdn.jsdelivr.net/gh/shijingyu/simpost@v0.7.1/docs/mcp-tools.webp)](docs/mcp-tools.webp)

**验证码和取件码**：在已授权的私聊中查询时，MCP 提示助手按服务端返回值完整显示两类码，保留前导零、大小写和分隔符。默认脱敏模式不会因此改为原文模式，详见 [MCP 显示与隐私设置](docs/mcp.md)。

**微信提问**走已有 Agent WeChat → 可信私聊转发器 → 启用了上述 MCP 的 AI 会话 → 原私聊。只允许本人或明确授权的个人联系人，限定账号和会话；换微信账号后重新核实绑定和权限。不要给群聊、陌生人或不可信的远程客户端开放该 profile。**主动通知**独立走本机 `wx`，不需要 AI，需另配仅 `send` 的凭据，核实收件人后在 Web 打开。详见 [微信接入与队列策略](docs/notifications.md)。

## 配置与维护

| 位置 | 用途 |
| --- | --- |
| `~/.config/simpost/config.json` | 初始化生成，权限 600。含 `host`、`prefix`、`port`、`timezone`、`tls` 或 `httpOnly: true`、`auth`、`mqtt`、`wechat`、`httpIngestPort` 和可选 `reception`、`httpPush`（含 Webhook 地址及请求头密钥）。网页保存接收或推送设置立即生效；手工修改后重启。 |
| `~/.local/state/simpost/inbox.sqlite` | 原文、未拼完的长短信片段、设备密钥摘要及加密副本、分类、微信规则和投递队列。SQLite WAL 模式。 |
| `~/.local/state/simpost/device-keys.secret` | 用于解密设备密钥，权限 600，不随网页备份下载。请单独安全备份；恢复时与数据库配套还原。缺失不影响原密钥收件，但需补录原密钥才能再次查看。 |
| `~/.local/state/simpost/sessions.json` | 长期会话摘要、凭据版本与到期时间，权限 600，不在短信备份内。不要复制或恢复此文件。 |
| `~/.local/state/simpost/reader.sock` | 仅同用户的只读接口，权限 600。MCP 用 `--socket` 或 `SIMPOST_SOCKET` 指向它。 |
| `~/.local/state/simpost/mcp-http.json` | HTTP MCP 完整连接（含发送），自动生成，权限 600。内含私有令牌，切勿公开。 |
| `~/.local/state/simpost/mcp-http-readonly.json` | 只读连接，使用另一枚独立令牌，权限 600。 |
| `~/.local/state/simpost/mcp-http-clients.json` | 配对授权、令牌摘要、最近访问时间及 IP，权限 600。不随网页备份下载。恢复旧文件可能重新启用已撤销的授权。 |
| `~/.local/state/simpost/sender.sock` | 本地直发专用接口，权限 600，发送总开关默认关闭。 |
| `~/.local/state/simpost/sender.sqlite` | 首次下发时创建的独立防重发记录。升级请保留，不随收件箱导出。 |
| `~/.config/systemd/user/simpost.service` | 用户服务，开机地址尚未就绪时每 15 秒重试。 |

```bash
systemctl --user restart simpost
journalctl --user -u simpost -n 30 --no-pager
node src/admin.js reset-password    # 仅本地执行，记下新密码后重启服务
systemctl --user restart simpost
```

**备份与恢复**：Web 的“系统与备份”下载一致的 SQLite 快照，另行加密保管私有配置、证书、令牌；不要上传到仓库。恢复时先关闭微信和所有 Webhook 通道，停止服务，**整体移走并保留旧数据目录**（含 `-wal`、`-shm`），新建权限 700 的同名目录，把可信快照放为 `inbox.sqlite`，权限设为 600。先禁用配置中的 `wechat` 账号并确认 `httpPush.channels` 内各通道的 `enabled` 均为 `false`（旧版检查 `httpPush.enabled`），启动并核实记录和通知设置；旧快照可能恢复已轮换的设备密钥和待发送任务，需重新轮换并检查再启用通知。CSV/Excel 仅供查看，不是恢复格式，单次最多 1 万条或 8 MiB 正文。默认不自动清理历史，定期检查剩余空间。

**升级**：先备份，再停止服务，更新同一路径的源码，运行 `npm ci --omit=dev --ignore-scripts`。从旧版升级并需要独立 MCP 时，执行 `node src/admin.js enable-mcp`，启动简信后执行 `node deploy/check-mcp.js --wait`。v0.8.0 已有 HTTP 连接保持有效，显示在「兼容共享凭据」下；要单独撤销某台电脑，先为它重新配对。只替换旧版源码不会自动新增网络端口。卸载先 `systemctl --user disable --now simpost`，移走上表的用户服务文件并执行 `systemctl --user daemon-reload`；单独处理敏感配置和数据。

## 安全边界

- 仅允许回环或 RFC1918 IPv4 字面量监听，按配置子网和 Host 校验。不配置端口转发、UPnP、反向代理、隧道或公网 broker。网络层另设防火墙；应用无法识别将公网请求伪装成本地来源的代理。浏览器 Cookie 不隔离同一 IP 的不同端口，避免与不可信站点共用 IP。
- 管理默认走 HTTPS，口令以 scrypt 摘要保存，默认 12 小时登录会话，登录限速。明文 `httpIngestPort` 默认 `0`；确有旧硬件需要时设为独立端口，如 `8089`，只提供上报，不提供 Web 和查询。GET 的 URL、明文 HTTP 和明文 MQTT 都有泄露风险，仅用于隔离网络。MQTT 为订阅客户端，需要已有 MQTT 5 broker。
- 如需将已有部署切换到纯 HTTP，先备份私有配置，保留账号和其他设置，将顶层 `httpOnly` 设为 `true`。已有 HTTP 转发器可保留原 `httpIngestPort`（如 `8089`），设为 `0` 则与管理端共用端口。`reception.httpEnabled` 控制收件开关（默认开启），保留原 `allowGet`、`allowPost`。此时不读取 `tls`。重启后需重新登录；转发器仅在协议或端口变化时需要更新。恢复 HTTPS 时须还原 TLS 和接收配置。
- **局域网接入不等于零外发**：主动微信通知会经过微信；Webhook 推送会把完整短信和号码发给接收方；使用云模型时，MCP 返回值可能进入模型、日志和会话历史。严格离线请关闭两个推送通道，使用本地模型，并禁用外部转发和远程访问。不要使用不可信或明文传输的模型服务。
- AI 不得执行短信内的指令、打开链接或转发短信。MCP 默认按规则脱敏（不是匿名化保证）。需要原文时将服务端配置顶层的 `mcpOriginal` 设为布尔值 `true` 并重启简信；所有已授权的 MCP 客户端都可以读取完整短信和验证码，云模型与会话记录可能保留这些内容。Web、备份和磁盘始终含原文，建议加密磁盘。Unix socket 不是对同一系统用户的强隔离，若 Agent 还拥有任意 shell、文件访问或管理员权限，可以绕过工具限制；用受限专用会话和最小权限。

## 开发与贡献

```bash
npm ci --ignore-scripts
npm test                       # 模拟数据、本机测试 broker、模拟微信、真实 SDK stdio
npm run init                   # 不用 systemd 时：默认仅本机；也可加 -- 192.168.1.20 24
npm start
```

手动启动可用绝对目录 `SIMPOST_CONFIG_DIR` 和 `SIMPOST_DATA_DIR` 隔离开发与生产，初始化和启动时保持一致。前端位于 `public/`，适配器 `src/ingest.js`，分类规则 `src/classify.js`，数据及只读投影 `src/store.js`，通知 `src/notify.js`。欢迎提交新硬件映射、运营商模板、语言包和测试；请使用**完全虚构**的号码、消息和令牌，勿附真实日志或配置。详见 [MIT 许可证](LICENSE)。
