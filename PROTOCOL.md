# Overlay link

Turn on **Settings > Advanced > Overlay link**.

- Windows: named pipe `\\.\pipe\vacuumtube` (other systems: `ytx.sock` in the user data folder)
- Token: file `ytx-pipe-token` in the user data folder (`%APPDATA%\VacuumTube` by default)
- One JSON object per line, UTF-8, both ways. `id` is yours and is echoed back.

```
> {"id":1,"cmd":"auth","token":"..."}
< {"id":1,"ok":true,"data":{"protocol":1}}
> {"id":2,"cmd":"subscribe"}
< {"id":2,"ok":true}
< {"event":"now","data":{"videoId":"...","title":"...","paused":false,"position":12.3,"duration":300,"rate":1,"at":1700000000000}}
```

| cmd | fields |
|---|---|
| `now` | |
| `subscribe`, `unsubscribe` | |
| `play`, `pause`, `toggle`, `next`, `prev` | |
| `seek`, `rel` | `value`: seconds |
| `vol` | `value`: 0-100 |
| `mute` | `value`: 1 or 0 |
| `open` | `videoId` |
| `window` | `action`: `show`, `minimize`, `restore`, `focus`, `onTop` (`value`: true/false), `bounds` (`x`, `y`, `width`; height is 16:9) |

Events are sent on changes only, not every second. Failures reply `{"ok":false,"error":"..."}`.
Search and related videos are not part of protocol 1.

C# client:

```csharp
var pipe = new NamedPipeClientStream(".", "vacuumtube", PipeDirection.InOut, PipeOptions.Asynchronous);
await pipe.ConnectAsync(2000);
var reader = new StreamReader(pipe);
var writer = new StreamWriter(pipe, new UTF8Encoding(false)) { AutoFlush = true };
await writer.WriteLineAsync(JsonSerializer.Serialize(new { id = 1, cmd = "auth", token }));
```
