-- {"order":1,"file":"","version":0,"arguments":["YoutubeLink"]}
-- Optional argument for other clients: Play = "0" only adds the song to the queue.
local HELPER = "http://youtube-proxy:5000"
local MUSIC_DIR = "/var/lib/mpd/music/"
local HOSTS = {
    ["youtube.com"] = true, ["www.youtube.com"] = true, ["m.youtube.com"] = true,
    ["music.youtube.com"] = true, ["youtu.be"] = true,
}

local AUDIO = { m4a = true, opus = true, ogg = true, mp3 = true, aac = true, flac = true }

local function fail(message)
    error(message, 0)
end

-- Only the video ID is taken from the link. Nothing else the user typed may
-- reach the shell command below.
local function video_id(link)
    local host, path = link:match("^%s*https?://([%w%.%-]+)/(%S*)%s*$")
    if not host or not HOSTS[host:lower()] then return nil end
    local id
    if host:lower() == "youtu.be" then
        id = path:match("^([%w_%-]+)")
    else
        id = path:match("^watch%?v=([%w_%-]+)") or path:match("^watch%?.*&v=([%w_%-]+)")
            or path:match("^shorts/([%w_%-]+)") or path:match("^live/([%w_%-]+)")
            or path:match("^embed/([%w_%-]+)")
    end
    return id and #id == 11 and id or nil
end

local function run(command)
    local handle = io.popen(command)
    local output = handle and handle:read("*a") or ""
    if handle then handle:close() end
    return output
end

local function find_download(id)
    local files = run("ls -1 " .. MUSIC_DIR .. "youtube/" .. id .. ".* 2>/dev/null")
    -- An interrupted download can leave a thumbnail or a partial file behind.
    for file, extension in files:gmatch("(youtube/[%w_%-]+%.(%w+))\n") do
        if AUDIO[extension] then return file end
    end
end

local id = video_id(mympd_arguments.YoutubeLink or "")
if not id then
    fail("This is not a link to a YouTube video.")
end

-- Returns the reply and whether it is good news.
local function ask_helper(path)
    local reply = run('curl -s --max-time 90 -w "\n%{http_code}" "' .. HELPER .. path .. "?id=" .. id .. '"')
    local text, status = reply:match("^(.*)\n(%d+)$")
    return text or "", status or "000"
end

-- Songs from the time when they were downloaded still play from the disk.
local uri = find_download(id)
if not uri then
    local reason, status = ask_helper("/resolve")
    if status == "000" then
        fail("The YouTube helper is not running. It needs \"youtube\" in COMPOSE_PROFILES.")
    elseif status ~= "200" then
        fail("This YouTube video can't be played. " .. reason)
    end
    uri = HELPER .. "/stream?id=" .. id
end

local rc, res = mympd.api("MYMPD_API_QUEUE_APPEND_URIS", {
    uris = { uri },
    play = mympd_arguments.Play ~= "0",
})
if rc ~= 0 then
    fail("MPD could not add the song: " .. tostring(type(res) == "table" and res.message or res))
end
return "Added 1 song from YouTube."
