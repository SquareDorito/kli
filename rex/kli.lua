-- KLI native integration for Rex (Mac + iOS)
-- Load from ~/.config/rex/init.lua with:
--   dofile("/Users/knoh/data/kli/rex/kli.lua")

local KLI_ROOT = "/Users/knoh/data/kli"
local KLI_URL = "http://127.0.0.1:3001"
local KLI_TUI_BIN = KLI_ROOT .. "/bin/kli-tui.mjs"
local NODE_BIN = "/opt/homebrew/bin/node"

local function read_file(path)
  local f = io.open(path, "r")
  if not f then return nil end
  local content = f:read("*a")
  f:close()
  return content
end

local function get_auth_cookie()
  local raw = read_file(KLI_ROOT .. "/data/auth.json")
  if not raw then return nil end
  local parsed = rex.json.decode(raw)
  if parsed and parsed.enabled and parsed.tokenHash then
    return "kli_auth=" .. parsed.tokenHash
  end
  return nil
end

local function kli_api(method, api_path, body_table)
  local argv = {
    "/usr/bin/curl",
    "-sS",
    "-X", method,
    "-H", "Content-Type: application/json",
  }
  local cookie = get_auth_cookie()
  if cookie then
    table.insert(argv, "-H")
    table.insert(argv, "Cookie: " .. cookie)
  end
  if body_table ~= nil then
    local encoded = rex.json.encode(body_table)
    if encoded then
      table.insert(argv, "-d")
      table.insert(argv, encoded)
    end
  end
  table.insert(argv, KLI_URL .. api_path)

  local res, err = rex.exec(argv, { timeout = 8 })
  if not res then
    return nil, err or "curl failed"
  end
  if not res.ok then
    return nil, (res.stderr ~= "" and res.stderr) or ("HTTP command failed (" .. tostring(res.code) .. ")")
  end
  local decoded, dec_err = rex.json.decode(res.stdout)
  if not decoded then
    return nil, dec_err or "invalid JSON from KLI"
  end
  if decoded.error then
    return nil, decoded.error
  end
  return decoded, nil
end

local function status_badge(status, suspended)
  if suspended then return "sleep" end
  if status == "red" then return "ATTN" end
  if status == "green" then return "working" end
  if status == "blue" then return "done" end
  if status == "bg" then return "bg" end
  return "idle"
end

local function open_worker_in_rex(sess)
  if not sess then return end

  -- Wake sleeping worker first
  if sess.suspended then
    local woke, err = kli_api("POST", "/api/sessions/" .. sess.tmuxName .. "/wake", {})
    if not woke then error("Failed to wake worker: " .. tostring(err), 0) end
    local refreshed = kli_api("GET", "/api/projects")
    if refreshed and refreshed.sessions then
      for _, s in ipairs(refreshed.sessions) do
        if s.tmuxName == sess.tmuxName then
          sess = s
          break
        end
      end
    end
  end

  -- Native Rex session: switch the active Rex client straight to it (Mac + iOS)
  if sess.backend == "rex" and sess.rexSessionId then
    rex.client.queue("session.select", { session_id = sess.rexSessionId })
    return
  end

  -- Legacy tmux worker: open a native Rex tab attached to the tmux session
  local w, err = rex.session.new_window{
    label = sess.label or sess.tmuxName,
    layout = rex.layout.block{
      flavor = "com.superlogical.terminal.shell",
      options = {
        command = { "/opt/homebrew/bin/tmux", "attach-session", "-t", sess.tmuxName },
        cwd = sess.projectPath or KLI_ROOT,
      },
    },
  }
  if err ~= nil then error(err, 0) end
  if w and w.window_id then
    rex.session.focus_window{ window_id = w.window_id }
  end
end

-- 1. Open / Switch KLI Project or Worker
rex.action{
  name = "kli_open",
  title = "KLI: Open Project / Worker",
  description = "Switch to any KLI worker or launch a new Rex-native agy worker for a project",
  category = "KLI",
  keywords = "kli project worker agy switch",
  run = function(ctx, args)
    local data, err = kli_api("GET", "/api/projects")
    if not data then
      error("KLI server unreachable (" .. tostring(err) .. ")", 0)
    end

    local projects = data.projects or {}
    local sessions = data.sessions or {}
    local usage_sessions = (data.usage and data.usage.sessions) or {}

    local proj_by_id = {}
    for _, p in ipairs(projects) do
      proj_by_id[p.id] = p
    end

    local items = {}
    local lookup = {}

    table.insert(items, {
      id = "__tui__",
      title = "Open KLI Dashboard (Clickable TUI)",
      subtitle = "Live projects, quota rings, dev servers & error monitor",
      icon = "terminal",
      detail = "TUI",
    })

    for _, s in ipairs(sessions) do
      if s.kind ~= "server" then
        local u = usage_sessions[s.tmuxName] or {}
        local st = status_badge(u.status, s.suspended)
        local ctx_txt = ""
        if u.source == "parsed" and u.contextPct ~= nil then
          ctx_txt = string.format(" · ctx %.0f%%", u.contextPct)
        end
        local proj = s.projectId and proj_by_id[s.projectId] or nil
        local proj_name = (proj and (proj.alias or proj.name)) or s.projectPath or ""
        local id = "sess:" .. s.tmuxName
        lookup[id] = { kind = "session", session = s }
        table.insert(items, {
          id = id,
          title = s.label or s.tmuxName,
          subtitle = proj_name .. " [" .. (s.backend or "tmux") .. "]" .. ctx_txt,
          icon = s.suspended and "clock" or "terminal",
          detail = st,
        })
      end
    end

    for _, p in ipairs(projects) do
      local id = "new:" .. p.id
      lookup[id] = { kind = "new_project", project = p }
      table.insert(items, {
        id = id,
        title = "+ New agy worker in " .. (p.alias or p.name),
        subtitle = p.path or "",
        icon = "plus",
        detail = "rex",
      })
    end

    local choice = rex.ui.pick{
      title = "KLI — Projects & Workers",
      placeholder = "Filter workers or projects…",
      items = items,
    }
    if choice == nil then return end

    if choice == "__tui__" then
      rex.invoke("kli_dashboard")
      return
    end

    local picked = lookup[choice]
    if not picked then return end

    if picked.kind == "session" then
      open_worker_in_rex(picked.session)
      return
    end

    if picked.kind == "new_project" then
      local p = picked.project
      local created, cerr = kli_api("POST", "/api/sessions", {
        projectId = p.id,
        projectName = p.alias or p.name,
        projectPath = p.path,
        kind = "agy",
        mode = "auto",
        effort = "medium",
        backend = "rex",
      })
      if not created or not created.session then
        error("Failed to create worker: " .. tostring(cerr), 0)
      end
      open_worker_in_rex(created.session)
    end
  end,
}

-- 2. Open Clickable KLI TUI Dashboard in a Rex Tab
rex.action{
  name = "kli_dashboard",
  title = "KLI: Open TUI Dashboard",
  description = "Open the interactive mouse-clickable KLI dashboard in a new Rex tab",
  category = "KLI",
  keywords = "kli tui dashboard sidebar",
  run = function(ctx, args)
    local w, err = rex.session.new_window{
      label = "KLI",
      layout = rex.layout.block{
        flavor = "com.superlogical.terminal.shell",
        options = {
          command = { NODE_BIN, KLI_TUI_BIN },
          cwd = KLI_ROOT,
        },
      },
    }
    if err ~= nil then error(err, 0) end
    if w and w.window_id then
      rex.session.focus_window{ window_id = w.window_id }
    end
  end,
}

-- 3. Open Clickable KLI Sidebar Split beside focused pane
rex.action{
  name = "kli_sidebar",
  title = "KLI: Toggle Sidebar Pane",
  description = "Open a narrow clickable KLI sidebar split to the left of the current pane",
  category = "KLI",
  keywords = "kli sidebar split tui",
  run = function(ctx, args)
    if not ctx.block_id then
      rex.invoke("kli_dashboard")
      return
    end
    local _, err = rex.session.new_split{
      block_id = ctx.block_id,
      direction = "left",
      ratio = 0.24,
      layout = rex.layout.block{
        flavor = "com.superlogical.terminal.shell",
        options = {
          command = { NODE_BIN, KLI_TUI_BIN, "--sidebar" },
          cwd = KLI_ROOT,
        },
      },
    }
    if err ~= nil then error(err, 0) end
  end,
}

-- 4. Dev Servers & Error Monitor Picker
rex.action{
  name = "kli_dev_servers",
  title = "KLI: Dev Servers",
  description = "Start, stop, restart, or inspect KLI-managed local dev servers",
  category = "KLI",
  keywords = "kli dev server port logs",
  run = function(ctx, args)
    local data, err = kli_api("GET", "/api/dev-servers")
    if not data then
      error("Failed to fetch dev servers: " .. tostring(err), 0)
    end

    local items = {}
    local lookup = {}
    for _, p in ipairs(data.projects or {}) do
      local running = p.runningServers and p.runningServers[1] or nil
      if running then
        local detail = ":" .. tostring(running.port) .. " running"
        local stop_id = "stop:" .. p.projectId
        lookup[stop_id] = { action = "stop", projectId = p.projectId, name = p.projectName }
        table.insert(items, {
          id = stop_id,
          title = "Stop " .. p.projectName,
          subtitle = "Running on http://localhost:" .. tostring(running.port),
          icon = "server",
          detail = detail,
        })
        local restart_id = "restart:" .. p.projectId
        lookup[restart_id] = { action = "restart", projectId = p.projectId, name = p.projectName }
        table.insert(items, {
          id = restart_id,
          title = "Restart " .. p.projectName,
          subtitle = "Restart dev server on :" .. tostring(running.port),
          icon = "server",
          detail = "restart",
        })
      else
        local start_id = "start:" .. p.projectId
        lookup[start_id] = { action = "start", projectId = p.projectId, name = p.projectName }
        table.insert(items, {
          id = start_id,
          title = "Start " .. p.projectName,
          subtitle = p.devScript or "npm run dev",
          icon = "server",
          detail = "stopped",
        })
      end
    end

    local choice = rex.ui.pick{
      title = "KLI — Local Dev Servers",
      placeholder = "Filter dev servers…",
      items = items,
    }
    if choice == nil then return end
    local act = lookup[choice]
    if not act then return end

    local _, aerr = kli_api("POST", "/api/dev-servers/" .. act.projectId .. "/" .. act.action, {})
    if aerr then error("Dev server " .. act.action .. " failed: " .. tostring(aerr), 0) end
  end,
}

-- 5. Sleep Idle Workers (RAM saver)
rex.action{
  name = "kli_sleep_idle",
  title = "KLI: Sleep Idle Workers",
  description = "Hibernate idle KLI agy workers to free RAM (click any sleeping worker to wake with --continue)",
  category = "KLI",
  keywords = "kli sleep hibernate ram memory",
  run = function(ctx, args)
    local res, err = kli_api("POST", "/api/sessions/suspend-idle", {})
    if not res then
      error("Sleep idle failed: " .. tostring(err), 0)
    end
    return { suspended = #(res.suspended or {}) }
  end,
}

-- 6. Quota & Context Overview
rex.action{
  name = "kli_quota",
  title = "KLI: Quota & Worker Context",
  description = "View 5h/weekly agy quota and per-worker context window usage",
  category = "KLI",
  keywords = "kli quota usage context limit",
  run = function(ctx, args)
    local data, err = kli_api("GET", "/api/projects")
    if not data then
      error("KLI unreachable: " .. tostring(err), 0)
    end
    local usage = data.usage or {}
    local fh = usage.fiveHour or {}
    local wk = usage.weekly or {}

    local items = {
      {
        id = "__fh__",
        title = string.format("5-Hour Quota: %.0f%% used", fh.pct or 0),
        subtitle = fh.resetText and ("Resets in " .. fh.resetText) or "Live from agy /usage",
        icon = "clock",
        detail = fh.source or "",
      },
      {
        id = "__wk__",
        title = string.format("Weekly Quota: %.0f%% used", wk.pct or 0),
        subtitle = wk.resetText and ("Resets in " .. wk.resetText) or "Live from agy /usage",
        icon = "star",
        detail = wk.source or "",
      },
    }

    local lookup = {}
    local usage_sessions = usage.sessions or {}
    for _, s in ipairs(data.sessions or {}) do
      if s.kind ~= "server" then
        local u = usage_sessions[s.tmuxName] or {}
        local id = "sess:" .. s.tmuxName
        lookup[id] = s
        local pct = u.contextPct or 0
        local tok_k = math.floor((u.contextTokens or 0) / 1000)
        table.insert(items, {
          id = id,
          title = s.label or s.tmuxName,
          subtitle = (u.model or "agy") .. " · " .. tostring(tok_k) .. "k tokens",
          icon = "terminal",
          detail = string.format("%.1f%% ctx", pct),
        })
      end
    end

    local choice = rex.ui.pick{
      title = "KLI — Quota & Worker Context",
      placeholder = "Select a worker to focus it…",
      items = items,
    }
    if choice and lookup[choice] then
      open_worker_in_rex(lookup[choice])
    end
  end,
}

-- Keybindings (Cmd+Option shortcuts that don't clash with Rex defaults)
rex.bind("alt+cmd+k", "kli_open")
rex.bind("alt+cmd+d", "kli_dashboard")
rex.bind("alt+cmd+l", "kli_sidebar")
rex.bind("alt+cmd+s", "kli_dev_servers")
