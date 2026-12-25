# Overlay integration (protocol 1)

Control VacuumTube from another program on the same PC.

## Setup
1. In VacuumTube, turn on **Settings > Advanced > Overlay link**.
2. Read the token from `%APPDATA%\VacuumTube\ytx-pipe-token` (portable installs: the data folder).
3. Connect to the named pipe `\\.\pipe\vacuumtube` (Linux/macOS: `ytx.sock` in the data folder).

Anyone holding the token can control playback and turn mirroring on, so don't log or share it.

## Messages
One JSON object per line, UTF-8 without BOM, max 8192 characters per request.

- Request: `{"id":1,"cmd":"..."}`. `id` is yours and is echoed back.
- Reply: `{"id":1,"ok":true,"data":...}` or `{"id":1,"ok":false,"error":"..."}`
- Event: `{"event":"now"|"mirror","data":{...}}`, no `id`

The first request must be `{"id":1,"cmd":"auth","token":"..."}`. A wrong token closes the connection.
Replies may arrive out of order and between events, so match them by `id`.

## Commands
| cmd | fields | reply data |
|---|---|---|
| `now` | | now object |
| `subscribe`, `unsubscribe` | | |
| `play`, `pause`, `toggle`, `next`, `prev` | | |
| `seek` | `value`: position in seconds | |
| `rel` | `value`: seconds forward (negative = back) | |
| `vol` | `value`: 0-100 | |
| `mute` | `value`: 1 or 0 | |
| `open` | `videoId`: 11 characters | |
| `window` | `action`: `show`, `minimize`, `restore`, `focus`, `onTop` (`value`: true/false), `bounds` (`x`, `y`, `width`; height is 16:9) | |
| `mirror` | none to query, `value`: true/false to set | mirror object |
| `mirrorLink` | | `{"link":"http://..."}` (contains the mirror token; fails while off) |

## Now object
`videoId`, `title`, `channel` (each may be null), `hasVideo`, `paused`, `position`, `duration` (seconds),
`rate`, `live`, `volume` (may be null), `muted`, `at` (Unix ms).

While playing: current position = `position + (now - at) / 1000 * rate`. Don't poll for it.

## Mirror object
`enabled` (the setting), `running` (port is open), `viewers`, `port`, `error` (null or text).

Turning it on from here is the same as using the settings menu, and stays on after a restart.
If `running` is false after `value: true`, read `error` (often the port is in use, e.g. by YtWrap).
Turning it off disconnects all viewers.

## Events
Only after `subscribe`. `now` is sent on playback changes, `mirror` when viewers or the mirror state change.
No events are sent on subscribe for the mirror, so query `mirror` once.

## Behaviour to design for
- VacuumTube may be closed: retry the connection every few seconds, not in a tight loop.
- `now` and playback commands fail if the page doesn't answer within 3 s or has no video.
- `next` / `prev` fail if the player doesn't support them.
- Search and related videos are not in protocol 1.
- `window` `onTop` can't be relied on over exclusive fullscreen games.

## C# client
```csharp
using System.Collections.Concurrent;
using System.IO;
using System.IO.Pipes;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

sealed class VacuumTubeClient : IAsyncDisposable
{
    readonly NamedPipeClientStream _pipe = new(".", "vacuumtube", PipeDirection.InOut, PipeOptions.Asynchronous);
    readonly ConcurrentDictionary<int, TaskCompletionSource<JsonNode?>> _pending = new();
    readonly SemaphoreSlim _write = new(1, 1);
    StreamWriter _out = null!;
    int _id;
    volatile bool _closed;

    /// Raised on a background thread: marshal to the UI thread.
    public event Action<string, JsonNode>? Event;
    public event Action? Disconnected;

    public async Task ConnectAsync()
    {
        var file = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "VacuumTube", "ytx-pipe-token");
        var token = (await File.ReadAllTextAsync(file)).Trim();
        await _pipe.ConnectAsync(2000);
        _out = new StreamWriter(_pipe, new UTF8Encoding(false)) { AutoFlush = true };
        _ = ReadLoop();
        await SendAsync("auth", new() { ["token"] = token });
    }

    public async Task<JsonNode?> SendAsync(string cmd, JsonObject? args = null)
    {
        if (_closed) throw new IOException("disconnected");
        var msg = args ?? new JsonObject();
        var id = Interlocked.Increment(ref _id);
        msg["id"] = id;
        msg["cmd"] = cmd;
        var tcs = new TaskCompletionSource<JsonNode?>(TaskCreationOptions.RunContinuationsAsynchronously);
        _pending[id] = tcs;
        try
        {
            await _write.WaitAsync();
            try { await _out.WriteLineAsync(msg.ToJsonString()); }
            finally { _write.Release(); }
            return await tcs.Task.WaitAsync(TimeSpan.FromSeconds(5));
        }
        finally { _pending.TryRemove(id, out _); }
    }

    async Task ReadLoop()
    {
        try
        {
            using var reader = new StreamReader(_pipe, Encoding.UTF8, false, 4096, leaveOpen: true);
            while (await reader.ReadLineAsync() is { } line)
            {
                var m = JsonNode.Parse(line)!;
                if (m["event"] is { } name) { Event?.Invoke(name.GetValue<string>(), m["data"]!); continue; }
                if (m["id"] is not { } id || !_pending.TryGetValue(id.GetValue<int>(), out var tcs)) continue;
                if (m["ok"]!.GetValue<bool>()) tcs.TrySetResult(m["data"]);
                else tcs.TrySetException(new InvalidOperationException(m["error"]!.GetValue<string>()));
            }
        }
        catch (Exception ex) when (ex is IOException or ObjectDisposedException or JsonException) { }
        _closed = true;
        foreach (var t in _pending.Values) t.TrySetException(new IOException("disconnected"));
        Disconnected?.Invoke();
    }

    public ValueTask DisposeAsync() => _pipe.DisposeAsync();
}
```

Use:
```csharp
await using var vt = new VacuumTubeClient();
vt.Event += (name, data) => Console.WriteLine($"{name}: {data.ToJsonString()}");
await vt.ConnectAsync();
await vt.SendAsync("subscribe");
await vt.SendAsync("toggle");
await vt.SendAsync("rel", new() { ["value"] = -10 });
var mirror = await vt.SendAsync("mirror", new() { ["value"] = true });
if (mirror!["running"]!.GetValue<bool>())
    Console.WriteLine((await vt.SendAsync("mirrorLink"))!["link"]);
```
