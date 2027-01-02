# 短信接入：网关或手机 → 简信 Simpost

只接入本人或已明确授权的设备。先在管理端为每台手机创建独立的设备 ID 和设备密钥。**设备密钥不是管理员密码，也不是 MQTT 账号密码**。双卡手机共用一组设备凭据，每条消息传稳定的 `sim`（例如 `sim1`、`sim2` 或卡名）。丢失密钥时轮换该设备密钥，并更新手机端；停用设备后旧请求不能入库。

优先使用 **HTTPS POST + Bearer**。只在受控内网开放端口，不做公网映射。以下编号、密钥和消息都是占位值。首次联调请发送不含个人信息的测试短信，确认发件人、卡槽和时间后再打开自动转发。

## 在网页配置接收通道

先进入正式后台的 **设备管理 → 添加设备**。在设备的 **接入说明** 或 **接收设置 → HTTP(S) 与 Webhook** 中查看同一份示例。切换协议、请求格式和卡槽后，分别复制地址、请求头及请求体。请求头已填入该设备的真实密钥，也能单独复制 `DEVICE_KEY`。不要在分享截图、录屏或演示时展示正式设备密钥，演示模式只显示模拟值。

旧版只保存了校验摘要。若示例提示缺少密钥副本，可从自己的转发器复制原密钥，选择 **校验并保存**，不会中断收件。没有原密钥时才需要手动重置并更新转发器。升级不会自动重置设备密钥。

| 页面 | 操作与范围 |
| --- | --- |
| HTTP(S) 与 Webhook | 配置全局开关、接收端口和 GET / POST；为所选设备生成接收地址与示例。支持共用管理 HTTPS 端口或指定独立端口。 |
| MQTT | 配置全局订阅。测试时向所填地址发送 MQTT 登录凭据并验证订阅权限，约 5 秒超时；不保存、不入库。保存设置时两个通道一起提交。 |
| 解析测试与字段映射 | 仅作用于所选设备。粘贴不含真实密钥的请求，模拟解析后核对卡名、发件人和内容，点击“保存字段映射”。只修改映射不会改写历史记录。 |
| 接收日志 | 手动刷新，按结果筛选，点开查看通道、格式、密钥来源、规范化字段名、消息编号或失败原因。密钥来源只显示预设标签。只保留本次运行最近 100 条处理记录，不记录原始请求、正文、密钥值、原始请求头或完整 URL。网络层拦截和到达处理器前的拒绝不一定有记录。 |

接收成功或去重后，点开日志可选择 **查看已入库短信**。详情从收件箱按编号读取，删除后无法通过日志恢复原文。

**纯 HTTP 模式：** 如果管理员已显式设置 `httpOnly: true`，后台和 Webhook 无需证书。收件可与后台共用端口，也可用独立端口（1024–65535），独立端口不提供管理页面或查询。关闭 HTTP 接收不会关闭后台。转发器请使用页面显示的地址，例如 `http://192.168.1.20:8089/api/webhook/sms/phone-a`，保留原设备 ID 和密钥。旧 HTTPS 地址不再可用。此模式会明文传输短信、设备密钥、登录密码和会话，仅限可信隔离内网。

**默认 HTTPS 模式的端口规则：** 修改接收端口不改变管理地址。独立端口范围 1024–65535，只提供 Webhook。迁移到独立 HTTPS 端口后，共用端口不再接收短信。切换前先确认防火墙放行、端口空闲；如需同一端口从 HTTP 改为 HTTPS，先关闭原通道并保存。新端口占用或配置写入失败时保留旧设置。记得同步更新转发设备。

**测试与入库的区别：** 模拟解析只检查内容与映射，不验证设备密钥或实际连通性。正式接收地址收到合法请求才会写入正式短信并应用通知规则。演示页面 `/?demo=1` 的保存和连接测试不改变正式配置、不开端口、不连接 Broker，重置即可恢复。

## 一、使用手机短信转发器

在手机的短信转发器中选择“自定义 Webhook”或“HTTP 请求”。服务器地址填写初始化时配置的局域网 IPv4；`127.0.0.1` 在手机上指手机本身，不是收件服务器。HTTPS 默认端口 `8088`，需让手机信任服务器证书并核对 IP，勿长期关闭证书校验。只支持明文 HTTP 的旧客户端需由管理员显式开启 HTTP（默认关闭）；明文会暴露密钥和短信，仅适合隔离网络。

| 转发器选项 | 推荐值 |
| --- | --- |
| 请求方式 | `POST` |
| 地址 | `https://192.168.1.20:8088/api/webhook/sms/phone-a`（替换 IP 和设备 ID） |
| 请求头 | `Authorization: Bearer DEVICE_KEY`、`Content-Type: application/json` |
| 字段 | `sender` → 发件人号码，`content` → 短信原文，`sim` → 卡槽，`receivedAt` → 接收时间，`externalId` → 消息唯一编号 |

使用应用自带的变量选择器和 JSON 编码功能，让换行、引号、反斜杠正确转义。没有可靠时间或消息 ID 时**删除对应字段**，不要传未替换的模板变量。应用不能安全拼出 JSON 时可改用 URL 编码表单。

示例（服务器本机 Bash，在默认配置目录下验证证书；把 IP 改成证书对应的地址）：

```bash
read -rsp '设备密钥: ' DEVICE_KEY; echo
printf 'Authorization: Bearer %s\n' "$DEVICE_KEY" | curl --fail-with-body \
  --cacert "$HOME/.config/simpost/server.crt" -H @- -H 'Content-Type: application/json' \
  --data '{"sender":"DEMO","content":"测试消息","sim":"sim2","externalId":"test-001"}' \
  'https://192.168.1.20:8088/api/webhook/sms/phone-a'
unset DEVICE_KEY
```

首次成功示例：`{"success":true,"code":200,"id":1,"duplicate":false}`。重试已保存消息仍返回成功，`duplicate` 为 `true`，`id` 指向原记录。同一设备、同一 SIM 上的 `externalId` 应唯一并在重试时保持不变；无外部 ID 时按设备、SIM、发件人和正文在 120 秒内去重。

### 固定密钥输入框

[接入说明（演示密钥）](webhook-demo.png) · [接收日志中的密钥来源（模拟设备）](webhook-auth.png)

1. 对于只提供 **服务地址** 和 **Token / Device Key** 的 JSON Webhook，先确认简信已开启 POST 接收。在 **设备管理 → 接入说明** 复制对应协议的 POST 地址，再单独复制设备密钥。密钥框不填请求头名称、冒号或 `Bearer`，不要将密钥拼在地址里。输入框的名称不一定是实际的 HTTP 请求头名称。
2. 选中需要的 SIM 卡，勾选 **启用** 并保存。先用不含真实信息的样例验证。进入 **接收设置 → 接收日志 → 刷新**，点开记录查看 **密钥来源**。该项只表示识别到的传入方式，并不代表校验通过。未识别时检查是否保存了密钥；401 时检查设备是否启用、密钥是否正确且各处一致。若没有记录，请先检查转发通道和网络。
3. 两张卡分别测试，核对发件人、正文和卡槽。`sim_slot: 2` 在解析测试中显示为 `2`，登记 `sim2` 后可自动匹配。若两张卡都落到默认 `sim1`，检查转发器是否上报了不同卡槽，必要时在 **解析测试与字段映射** 指定实际字段。

### 卡槽匹配

简信只在**同一设备**内匹配。比如登记了 `sim1` 和 `sim2`，上报 `1`、`SIM1`、`SIM 1`、`slot1` 都归到 `sim1`，上报 `2` 则归到 `sim2`。不需要修改网关或重发历史短信。

模拟示例：已登记四张卡，历史上报的 `1` 显示在 `sim1`，不会多出第五张卡。[电脑端](slot-aliases.png) · [手机端](mobile-slot-aliases.png)

- 优先按原文精确匹配。仅在同编号只有一条登记时兼容其他写法。若同时登记 `1` 和 `sim1`，两者仍各自匹配，`SIM 1` 会单独显示，不关联任何号码。
- 支持 1–6 位数字，可加 `sim`、`slot`、`卡槽`、`卡` 前缀，前缀不分大小写，后面可加一个空格、下划线或短横线。按数字值比较，`0` 不会变成 `1`。自定义卡名按原文匹配，没有对应登记时保留上报值。
- 收件箱、筛选和用量统计按当前登记归类，移除登记会恢复原始卡名。新推送取入库时的登记号码，不从正文读取号码，也不会重发历史短信。重试去重和长短信拼接仍使用原始卡名，重试或分段上报时请保持写法一致。

### 地址、鉴权和请求体

- `POST` 或 `GET /api/webhook/sms/:deviceId`，也可直接使用 `/api/webhook/sms`，并传 `X-Device-Id` 请求头、顶层 `device_id` / `deviceId` 字段或同名查询参数。ID 仅含英文字母、数字、`_`、`-`，长度 1–48。多处提供的编号必须相同；不能用设备 A 的密钥写入 B。
- 推荐 `Authorization: Bearer DEVICE_KEY` 或 `X-Device-Key: DEVICE_KEY`。固定格式转发器也可用 `Token`、`X-Token`、`Device-Key`、`DeviceKey` 请求头直接传密钥，或 `Authorization: Token DEVICE_KEY`、`Authorization: DEVICE_KEY`。不接受 Basic。这里只适用于 HTTP(S) 收件接口，不改变管理端、MCP 或 MQTT 的鉴权。
- HTTP(S) 正文顶层支持 `token`、`Token`、`deviceKey`、`device_key`，不能将这些字段映射为短信内容等业务字段。自定义密钥路径仍可使用。选择一种方式即可；多处传入的值必须一致，重复的同名认证头会被拒绝。仅为旧设备保留查询参数 `token`。**GET 的短信和 URL 中的 token 会进入浏览历史、代理日志或诊断记录，HTTPS 也不能避免这些泄露。** 不要在浏览器中打开带真实密钥的链接，禁用请求体、认证头和查询串日志。
- POST 支持 UTF-8 JSON 对象、`application/x-www-form-urlencoded` 表单、`text/plain` 纯文本。一次一条，正文最多 64 KiB，不接受压缩。表单示例：`from=%2B10000&msg=Hello%20world&sim_name=sim2`。号码开头的 `+` 要编码为 `%2B`。纯文本直接使用整个请求体作正文，发件人可放在 `?sender=DEMO` 或 `X-Sender`；仅纯文本缺省时记作“未知发件人”。
- GET 只使用查询参数，完整 URL 最多 8192 字节。如转发器只能 GET，建议仍用请求头传密钥：`/api/webhook/sms/phone-a?from=DEMO&msg=Hello&sim=sim1`。不接受重复的查询或表单字段。

### 常见字段名

按正文顶层、`data`、`sms` 对象、查询参数的顺序查找。每组按表中顺序取第一个匹配字段；`phone` 可能是本机号码，因此发件人优先取上述来源中明确指定的 `sender`。字符串长度以 JavaScript UTF-16 码元计，整数编号会转为字符串。

| 统一字段 | 自动识别的名称 | 规则 |
| --- | --- | --- |
| `sender` | `sender`, `from`, `number`, `phone`, `address`, `mobile`, `phoneNumber`, `phone_number`, `from_number`, `send_from`, `发件人`, `发送方`, `来源号码` | 1–96 |
| `content` | `content`, `message`, `text`, `body`, `msg`, `sms_body`, `smsBody`, `短信内容`, `内容` | 1–8192，保留换行与首尾空格，不可全空白 |
| `sim` | `sim`, `sim_name`, `simName`, `simId`, `sim_id`, `simSlot`, `sim_slot`, `slot`, `simInfo`, `sim_info`, `卡槽` | 1–64，默认 `sim1`，数字 `0` 不视为空 |
| `receivedAt` | `receivedAt`, `received_at`, `timestamp`, `time`, `date`, `receive_time`, `receiveTime`, `send_time`, `接收时间` | Unix 秒/毫秒或 ISO 日期时间；推荐带时区，如 `2025-01-01T08:00:00+08:00` |
| `externalId` | `externalId`, `external_id`, `messageId`, `message_id`, `msgId`, `msg_id`, `sms_id`, `smsId` | 最长 128，缺省为空 |

未传时间时使用服务器当前时间。时间必须介于 2000-01-01 UTC 到当前时间后 24 小时；兼容 `YYYY-MM-DD HH:mm:ss`，不带时区的日期时间按 Node 进程的本地时区解析。

### 长短信分段

手机已合并长短信时正常上报整条即可。若网关逐段上报，**每段**提供同一设备、卡槽、发件人和唯一分组 ID，并注明总数和从 1 开始的序号。例如分别上报：

```json
{"from":"10690000","sim":"sim6","content":"第一段\n","multipart":{"id":"demo-group-42","total":2,"index":1}}
```
```json
{"from":"10690000","sim":"sim6","content":"第二段","multipart":{"id":"demo-group-42","total":2,"index":2}}
```

- 在顶层、`data` 或 `sms` 中任选一处提供一组信息。也支持同层 `concatRef,concatTotal,concatSeq` 或 `concat_ref,concat_total,concat_seq`，可用于表单。分组 ID 为不超过 128 字符的非空字符串或安全整数；易复用的网关短编号请先扩展为唯一值。共 2–255 段，整条上限 8192 个 UTF-16 码元；超限报错，不截断。
- 允许乱序和重复分段。未收齐时返回 `{success:true,code:200,id:null,pending:true,duplicate:false}`（重复段为 `duplicate:true`），不进收件箱、不推送。全部收齐后按序直接拼接，保留空白和换行，采用序号 1 的接收时间，再统一入库和推送。整组重传按设备、卡槽、发件人、分组 ID 和完整正文去重，不依赖单段 `externalId`。
- 分段缺字段或越界返回 400，同组总数不一致或相同序号正文冲突返回 409。暂存分段在 SQLite 中保留至多约 24 小时，每设备最多 64 组、总计 256 组，超额返回 429。**没有分组信息时视为独立短信**，不按发件人或相邻时间猜测拼接。

### 自定义嵌套 JSON

例如手机只能发送以下对象，设备编号仍放在接收路径或请求头：

```json
{
  "auth": { "secret": "DEVICE_KEY" },
  "event": {
    "items": [{ "contact": { "name": "DEMO" }, "text": "测试消息" }],
    "sim": 0, "time": 1704067200, "id": "m001"
  }
}
```

在该设备的字段映射中填写下列对象。左侧是固定的目标字段，右侧是从正文根对象开始的点路径；数组用从 0 开始的数字下标。没有映射的字段继续用别名，已映射的字段只读取指定路径。此功能不展开批量消息，不执行表达式。

```json
{
  "sender": "event.items.0.contact.name",
  "content": "event.items.0.text",
  "sim": "event.sim",
  "receivedAt": "event.time",
  "externalId": "event.id",
  "token": "auth.secret"
}
```

映射路径最长 256 字符，不支持含点号的单个键、方括号或空段。不得使用 `__proto__`、`prototype`、`constructor`，也不能将密钥映射到短信字段（如 `token` → `data.message`）。设备 ID 不可通过嵌套映射重定向。

## 二、使用已有的局域网 MQTT broker

SimPost 是**订阅客户端，不是 broker**。默认关闭；需要支持 MQTT 5 的 broker（例如 Mosquitto 2），手机可以使用 MQTT 3.1.1 或 5 发布。仅支持明文 TCP，务必使用受控的隔离网络、账号、主题 ACL 和防火墙。broker 能读取每条消息及设备密钥，不要使用公共服务或授权其他账号旁听/桥接该主题；不满足这些要求时请选择 HTTPS。

建议在“接收设置 → MQTT”配置，也可手工修改服务器配置的 `mqtt` 部分，保留其他字段，手工修改后重启。若 broker 与服务器同机且监听回环，使用 `127.0.0.1` 即可。网页不会返回已保存密码；更换主机、端口或账号时必须明确清除或重新输入密码。

```json
{
  "mqtt": {
    "enabled": true,
    "host": "192.168.1.20",
    "port": 1883,
    "username": "simpost-reader",
    "password": "REPLACE_WITH_BROKER_PASSWORD",
    "topicPrefix": "simpost/sms"
  }
}
```

- `host` 只接受 `10.0.0.0/8`、`172.16.0.0/12`、`192.168.0.0/16`、`127.0.0.0/8` 的规范 IPv4 字面量，或固定解析为 `127.0.0.1` 的 `localhost`。不解析域名，不跟随代理或 broker 重定向。端口为整数 1–65535。
- 主题前缀最多 128 字符，使用英文字母、数字、点、短横线、下划线和非空 `/` 分段。不含通配符和首尾 `/`。一个客户端统一订阅 `simpost/sms/+`，最高 QoS 1。手机以 **QoS 1、retain=false** 向 `simpost/sms/phone-a` 发送单个 UTF-8 JSON 对象：

```json
{"device_id":"phone-a","token":"DEVICE_KEY","from":"DEMO","msg":"测试消息","sim_name":"sim2","externalId":"m-002"}
```

主题最后一级是设备 ID；若正文也传设备编号必须一致。**每条消息**必须有该设备的 `token`（或映射的密钥字段），不能用 broker 登录替代。支持上文同样的字段映射和 64 KiB 正文限制。客户端不接收历史保留消息，要求 broker 保留实时消息的 RETAIN 标志并拒绝该标志为真的消息。订阅使用干净会话，断开约 3 秒后自动尝试重连和重新订阅；离线消息没有补发保证。QoS 1 表示协议层交付，不代表已入库；请用管理端核对。

最大同时在途 QoS 消息数为 16，按固定 60 秒窗口每设备最多 60 条、整个订阅端最多 600 条，错误凭据也计入；超限丢弃。状态 `connected` 仅在 QoS 1 订阅成功后为真；最近一次失败可看 `error`，成功订阅或入库会清除该字段。不要开启包含报文的调试日志。

### Mosquitto 2 示例（独立实例）

以下为示例配置，不要覆盖已有密码库。将 IP 换成 broker 自己的局域网地址，只允许服务器和指定手机访问端口。首次在**新密码文件**中建两个账号，交互设置不同密码：

```sh
mosquitto_passwd -c /etc/mosquitto/simpost.passwd simpost-reader
mosquitto_passwd /etc/mosquitto/simpost.passwd phone-a
```

授权文件 `/etc/mosquitto/simpost.acl`：

```text
user simpost-reader
topic read simpost/sms/+

user phone-a
topic write simpost/sms/phone-a
```

独立 broker 的配置片段：

```text
listener 1883 192.168.1.20
allow_anonymous false
password_file /etc/mosquitto/simpost.passwd
acl_file /etc/mosquitto/simpost.acl
retain_available false
max_qos 1
max_connections 10
message_size_limit 65536
max_packet_size 66560
```

确保 broker 服务账号能读取密码库和 ACL、其他普通账号不能读取密码库。重启 broker 后，给每部新增手机建立单独账号并只授予本机主题写权限。`retain_available` 和部分限制影响整个实例，共用 broker 时不要直接套用。

## 三、排查

- `400`：核对设备 ID 是否冲突、字段类型、时间、映射及转义；`401`：检查设备是否启用、密钥是否已轮换、是否误用了另一设备或 broker 密码。
- `413` / `414`：缩小正文或 URL，长内容改用 POST。`415`：检查 Content-Type、UTF-8 和是否启用压缩。`429`：同一来源 IP 的 Webhook 每分钟最多 120 次请求，请降低重试频率。
- MQTT 连不上：检查 IP 和监听地址、账号、主题读权限、端口、MQTT 5 与 QoS 1 支持。已连接但没有入库：检查主题最后一级、逐条 token、retain 开关、映射和限流。
- 本地验证：安装开发依赖后运行 `node --test test/ingest.test.js`；只在回环地址随机端口上运行临时 HTTP 服务和 Aedes broker，不需要真实短信或外部 broker。
