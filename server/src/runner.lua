-- The "mympd" functions that scripts expect, after https://jcorporation.github.io/myMPD/luadoc/
-- "native" holds what only the server program can do, and is gone before the script starts.
local native, script = ...
local NAMES = { [0] = "emerg", "alert", "crit", "error", "warn", "notice", "info", "debug" }
local REASONS = {
    ["200"] = "OK", ["301"] = "Moved Permanently", ["302"] = "Found", ["400"] = "Bad Request",
    ["403"] = "Forbidden", ["404"] = "Not Found", ["500"] = "Internal Server Error",
}

json = { encode = native.json_encode, decode = native.json_decode }
-- A script must not end the program that runs all scripts.
os.exit = function() error("os.exit is not available", 0) end

mympd = { _version = "0.6.0" }
mympd_state = {}
mympd_arguments = script.arguments
mympd_env = {
    partition = "default",
    requestid = script.requestid,
    scriptevent = script.event,
    scriptname = script.name,
    var = script.variables,
    workdir = "/tmp",
    cachedir_cover = "/tmp",
    cachedir_lyrics = "/tmp",
    cachedir_misc = "/tmp",
    cachedir_thumbs = "/tmp",
}

function mympd.api(method, params)
    local reply = json.decode(native.api(method, json.encode(params or {})))
    if reply.result then return 0, reply.result end
    local problem = reply.error or { message = "No reply" }
    if problem.method == "GENERAL_API_UNKNOWN" then error("Invalid method", 0) end
    return 1, problem
end

function mympd.api_partition(_, method, params)
    return mympd.api(method, params)
end

function mympd.init()
    local rc, player = mympd.api("MYMPD_API_PLAYER_STATE")
    if rc ~= 0 then return rc, player end
    local rc2, settings = mympd.api("MYMPD_API_SETTINGS_GET")
    if rc2 ~= 0 then return rc2, settings end
    local options = settings.partition or {}
    local states = { stop = 1, play = 2, pause = 3 }
    local modes = { ["0"] = 0, ["1"] = 1, oneshot = 2 }
    local jukebox = { off = 0, song = 1, album = 2, script = 3 }
    local gains = { off = 0, auto = 1, track = 2, album = 3 }
    mympd_state = {
        partition = "default",
        play_state = states[player.state] or 0,
        volume = player.volume,
        song_id = player.currentSongId,
        song_pos = player.songPos,
        next_song_id = player.nextSongId,
        next_song_pos = player.nextSongPos,
        elapsed_time = player.elapsedTime,
        total_time = player.totalTime,
        queue_length = player.queueLength,
        queue_version = player.queueVersion,
        start_time = os.time() - (player.elapsedTime or 0),
        auto_play = options.autoPlay,
        random = options.random,
        ["repeat"] = options["repeat"],
        crossfade = options.crossfade,
        mixrampdb = options.mixrampDb,
        mixrampdelay = options.mixrampDelay,
        single_state = modes[options.single],
        consume_state = modes[options.consume],
        replaygain = gains[options.replaygain],
        jukebox_mode = jukebox[options.jukeboxMode],
        jukebox_playlist = options.jukeboxPlaylist,
        jukebox_queue_length = options.jukeboxQueueLength,
        jukebox_uniq_tag = options.jukeboxUniqTag,
        jukebox_last_played = options.jukeboxLastPlayed,
        jukebox_ignore_hated = options.jukeboxIgnoreHated,
        jukebox_min_song_duration = options.jukeboxMinSongDuration,
        jukebox_max_song_duration = options.jukeboxMaxSongDuration,
        mympd_uri = script.server,
        mympd_uri_plain = script.server,
        music_directory = settings.musicDirectoryValue or "",
        playlist_directory = settings.playlistDirectoryValue or "",
    }
    return 0
end

-- Messages

local function message(severity, text)
    local params = { facility = "script", severity = severity, message = text, data = {} }
    return json.encode({ jsonrpc = "2.0", method = "notify", params = params })
end

function mympd.jsonrpc_notification(severity, text) return message(NAMES[severity] or "info", text) end
function mympd.jsonrpc_error(text) return message("error", text) end
function mympd.jsonrpc_warn(text) return message("warn", text) end

function mympd.dialog(title, data, callback)
    local params = { message = title, data = data, callback = callback }
    return json.encode({ jsonrpc = "2.0", method = "script_dialog", params = params })
end

function mympd.notify_client(severity, text) native.notify(true, NAMES[severity] or "info", text) end
function mympd.notify_partition(severity, text) native.notify(false, NAMES[severity] or "info", text) end
function mympd.log(level, text) native.log(NAMES[level] or "info", tostring(text)) end

-- Replies of scripts that are called by a web address

function mympd.http_reply(status, header, body)
    status = tostring(status)
    header = header or ""
    if header ~= "" and header:sub(-2) ~= "\r\n" then header = header .. "\r\n" end
    body = body or ""
    return "HTTP/1.1 " .. status .. " " .. (REASONS[status] or "Unknown") .. "\r\n"
        .. "Content-length: " .. #body .. "\r\nConnection: close\r\n" .. header .. "\r\n" .. body
end

function mympd.http_redirect(location)
    return mympd.http_reply("302", "Location: " .. location .. "\r\n", "")
end

local function http_json(content)
    content.jsonrpc = "2.0"
    content.id = script.requestid
    return mympd.http_reply("200", "Content-Type: application/json\r\n", json.encode(content))
end

local function http_problem(severity, method, text)
    return http_json({ error = { facility = "script", severity = severity, method = method, message = text, data = {} } })
end

function mympd.http_jsonrpc_response(result) return http_json({ result = result }) end
function mympd.http_jsonrpc_error(method, text) return http_problem("error", method, text) end
function mympd.http_jsonrpc_warn(method, text) return http_problem("warn", method, text) end

local TYPES = {
    jpg = "image/jpeg", jpeg = "image/jpeg", png = "image/png", webp = "image/webp", gif = "image/gif",
    avif = "image/avif", svg = "image/svg+xml", json = "application/json", txt = "text/plain",
}

function mympd.http_serve_file(path)
    local content = mympd.read_file(path)
    if not content then return mympd.http_reply("404", "", "") end
    local kind = TYPES[(path:match("%.(%w+)$") or ""):lower()] or "application/octet-stream"
    return mympd.http_reply("200", "Content-Type: " .. kind .. "\r\n", content)
end

function mympd.http_serve_file_rm(path)
    local reply = mympd.http_serve_file(path)
    os.remove(path)
    return reply
end

mympd.http_serve_file_from_cache = mympd.http_serve_file

-- The web

function mympd.http_client(method, uri, extra_headers, payload)
    return native.http(method, uri, extra_headers or "", payload or "")
end

function mympd.http_download(uri, extra_headers, out)
    local rc, status, headers, body = mympd.http_client("GET", uri, extra_headers, "")
    if rc ~= 0 or status ~= 200 then return 1, status, headers, nil end
    local file = io.open(out, "wb")
    if not file then return 1, status, headers, nil end
    file:write(body)
    file:close()
    return 0, status, headers, out
end

function mympd.http_header_get(headers, name)
    for key, value in pairs(headers) do
        if tostring(key):lower() == name:lower() then return value end
    end
end

-- Texts

function mympd.isnilorempty(text) return text == nil or text == "" end
function mympd.trim(text) return (text:gsub("^%s+", ""):gsub("%s+$", "")) end

function mympd.splitlines(text)
    local lines = {}
    for line in text:gmatch("[^\r\n]+") do table.insert(lines, mympd.trim(line)) end
    return lines
end

function mympd.htmlencode(text)
    return (text:gsub("[&<>\"']", { ["&"] = "&amp;", ["<"] = "&lt;", [">"] = "&gt;", ['"'] = "&quot;", ["'"] = "&#39;" }))
end

function mympd.urlencode(text)
    return (text:gsub("[^%w%-_%./]", function(c) return string.format("%%%02X", c:byte()) end))
end

function mympd.urldecode(text, form)
    if form then text = text:gsub("+", " ") end
    return (text:gsub("%%(%x%x)", function(hex) return string.char(tonumber(hex, 16)) end))
end

function mympd.firstTableValue(list) return type(list) == "table" and list[1] or "" end

function mympd.tblvalue_in_list(names, list)
    for name in names:gmatch("[^,]+") do
        for _, value in ipairs(list) do
            if mympd.trim(name) == value then return true end
        end
    end
    return false
end

function mympd.check_arguments(wanted)
    for name, rule in pairs(wanted) do
        local value = mympd_arguments[name]
        if value == nil then return false, "Argument " .. name .. " not found." end
        if rule == "notempty" and value == "" then return false, "Argument " .. name .. " is empty." end
        if rule == "number" and not tonumber(value) then return false, "Argument " .. name .. " is not a number." end
    end
    return true
end

mympd.hash_md5, mympd.hash_sha1, mympd.hash_sha256 = native.md5, native.sha1, native.sha256

-- Files, commands and memory

function mympd.sleep(ms) native.sleep(math.max(0, math.floor(ms))) end

function mympd.read_file(path)
    local file = path and io.open(path, "rb")
    if not file then return nil end
    local content = file:read("a")
    file:close()
    return content
end

function mympd.remove_file(path)
    local done, reason = os.remove(path)
    if not done then mympd.log(3, reason) end
    return done, reason
end

function mympd.tmp_file() return os.tmpname() end

local EXTENSIONS = {
    ["image/jpeg"] = "jpg", ["image/png"] = "png", ["image/webp"] = "webp", ["image/gif"] = "gif", ["image/avif"] = "avif",
}

local function picture_type(path)
    local file = io.open(path, "rb")
    local start = file and file:read(12) or ""
    if file then file:close() end
    if start:sub(1, 3) == "\xff\xd8\xff" then return "image/jpeg" end
    if start:sub(1, 4) == "\x89PNG" then return "image/png" end
    if start:sub(1, 4) == "GIF8" then return "image/gif" end
    if start:sub(9, 12) == "WEBP" then return "image/webp" end
    if start:sub(5, 12) == "ftypavif" then return "image/avif" end
end

-- The browser keeps these pictures. The files only last until the script has sent them.
local function keep(source, name, kind)
    local extension = EXTENSIONS[kind or picture_type(source)]
    if not extension then return 1, "Unknown file type" end
    local path = "/tmp/" .. native.sha1(name) .. "." .. extension
    local done, reason = os.rename(source, path)
    if not done then return 1, reason end
    return 0, path
end

mympd.cache_cover_write, mympd.cache_thumbs_write, mympd.cache_misc_write = keep, keep, keep

function mympd.cache_lyrics_write(text, uri)
    local path = "/tmp/" .. native.sha1(uri) .. ".json"
    local file, reason = io.open(path, "wb")
    if not file then return 1, reason end
    file:write(text)
    file:close()
    return 0, path
end

function mympd.update_mtime(path)
    local file = io.open(path, "ab")
    if not file then return 1 end
    file:close()
    return os.execute("touch -- '" .. path:gsub("'", "'\\''") .. "'") and 0 or 1
end

function mympd.os_capture(command)
    local handle = io.popen(command)
    if not handle then return "" end
    local output = handle:read("a")
    handle:close()
    return mympd.trim(output)
end

function mympd.tmpvar_set(key, value, lifetime)
    native.remember(key, tostring(value), lifetime or 0)
    return 0
end
function mympd.tmpvar_get(key) return native.recall(key) end
function mympd.tmpvar_delete(key)
    native.forget(key)
    return 0
end
function mympd.tmpvar_list() return native.recall_all() end

-- Runs the script, and tells the server how it went.
return function(chunk)
    local ok, result = pcall(chunk)
    if ok then
        if type(result) == "string" or type(result) == "number" then return "value", tostring(result) end
        return "nothing", ""
    end
    if type(result) == "string" then return "error", "Runtime error: " .. result end
    if type(result) == "userdata" then
        -- A problem in the program itself, which adds where it happened below.
        local reason = tostring(result):gsub("^runtime error: ", ""):match("^[^\n]*")
        return "error", "Runtime error: " .. reason
    end
    return "error", "Runtime error"
end
