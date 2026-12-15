const mineflayer = require("mineflayer");

// ==================== CẤU HÌNH THÔNG TIN ====================
const SERVER_IP = "mairap.xyz";
const SERVER_PORT = 25565;
const MINECRAFT_VERSION = "26.1.2";

const USERNAME = "Noridomi2k7";
const PASSWORD = "8866802007";

// Lệnh quay về khi bị chết
const DEATH_HOME_COMMAND = "/home tuonglai";

// Thời gian nhấn giữ mỗi phím di chuyển (0.7 giây = 700ms)
const MOVE_HOLD_MS = 700;
const MOVE_GAP_MS = 200;

// Chu kỳ di chuyển 4 hướng: 1 phút (60000ms)
const CYCLE_INTERVAL_MS = 60 * 1000;

// Chu kỳ kiểm tra và in số stack vàng: 5 phút (300000ms)
const GOLD_CHECK_INTERVAL_MS = 5 * 60 * 1000;

// Cấu hình tự động /doivang khi túi đồ đầy vàng
const EXCHANGE_GOLD_COMMAND = "/doivang";
const EXCHANGE_GOLD_SLOT = 14; // Hàng 2, cột 6: Quy Đổi [100.000.000 vàng]
const EXCHANGE_CLICK_TIMES = 2; // Bấm chuột trái 2 lần
const MIN_FREE_SLOTS_TO_EXCHANGE = 0; // Còn trống <= 2 ô trong 36 ô túi đồ thì đổi vàng
const MIN_GOLD_COUNT_TO_EXCHANGE = 1000; // Tối thiểu có 1000 vàng mới gọi /doivang

// Nếu muốn bot mở thêm kho /pv để đếm vàng, điền vào mảng này, ví dụ: ["/pv 1", "/pv 2", "/pv 3"]
const CHECK_PV_COMMANDS = [];

// Ô tay cầm phụ (Off-hand) trong túi đồ người chơi luôn là Slot 45
const OFFHAND_SLOT = 45;
// ============================================================

let bot = null;
let isReconnecting = false;
let timers = [];
let moveInterval = null;
let goldCheckInterval = null;

function log(message) {
  console.log(`[${new Date().toLocaleTimeString()}] [${USERNAME}] ${message}`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function clearAllTimers() {
  timers.forEach((t) => clearTimeout(t));
  timers = [];
  if (moveInterval) {
    clearInterval(moveInterval);
    moveInterval = null;
  }
  if (goldCheckInterval) {
    clearInterval(goldCheckInterval);
    goldCheckInterval = null;
  }
}

// ==================== BỘ ĐẾM STACK VÀNG & KIỂM TRA TÚI ĐỒ ====================

const GOLD_ITEM_LABELS = {
  gold_block: "Khối vàng",
  gold_ingot: "Thỏi vàng",
  gold_nugget: "Hạt vàng",
  raw_gold: "Vàng thô",
  raw_gold_block: "Khối vàng thô"
};

function formatStackText(totalCount) {
  const stacks = Math.floor(totalCount / 64);
  const remainder = totalCount % 64;
  if (remainder === 0) return `${stacks} stack (${totalCount})`;
  return `${stacks} stack + ${remainder} (${totalCount})`;
}

function getEmptyInventorySlots(botInstance) {
  if (!botInstance || !botInstance.inventory || !botInstance.inventory.slots) return 36;
  let emptyCount = 0;
  for (let slot = 9; slot <= 44; slot++) {
    if (!botInstance.inventory.slots[slot]) {
      emptyCount++;
    }
  }
  return emptyCount;
}

function countGoldInSlots(slots, startSlot, endSlot) {
  const counts = {};
  let totalAllGold = 0;

  if (!slots) return { counts, totalAllGold };

  for (let i = startSlot; i < endSlot; i++) {
    const item = slots[i];
    if (!item || !item.name) continue;
    const name = item.name.toLowerCase();

    if (GOLD_ITEM_LABELS[name]) {
      counts[name] = (counts[name] || 0) + item.count;
      totalAllGold += item.count;
    }
  }

  return { counts, totalAllGold };
}

function buildGoldReportString(counts) {
  const parts = [];
  for (const [key, count] of Object.entries(counts)) {
    if (count > 0) {
      parts.push(`${GOLD_ITEM_LABELS[key]}: ${formatStackText(count)}`);
    }
  }
  return parts.length > 0 ? parts.join(" | ") : "0 stack (Không có vàng)";
}

async function waitForWindowOpen(botInstance, timeoutMs = 4000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (botInstance.currentWindow) {
      botInstance.currentWindow.requiresConfirmation = false;
      return botInstance.currentWindow;
    }
    await sleep(100);
  }
  return null;
}

// ==================== LUỒNG CHÍNH CỦA BOT ====================

function createBot() {
  if (bot) return;
  isReconnecting = false;

  log(`Đang kết nối tới ${SERVER_IP}:${SERVER_PORT}...`);

  try {
    bot = mineflayer.createBot({
      host: SERVER_IP,
      port: SERVER_PORT,
      username: USERNAME,
      version: MINECRAFT_VERSION === "auto" ? false : MINECRAFT_VERSION,
      auth: "offline",
      hideErrors: true
    });
  } catch (err) {
    bot = mineflayer.createBot({
      host: SERVER_IP,
      port: SERVER_PORT,
      username: USERNAME,
      version: false,
      auth: "offline",
      hideErrors: true
    });
  }

  let hasStartedWorkflow = false;
  let lastLoginTime = 0;
  let isMoving = false;
  let isCheckingGold = false;
  let isExchangingGold = false;

  bot.on("windowOpen", (window) => {
    window.requiresConfirmation = false;
  });

  // Bấm vào ô tay cầm phụ (Slot 45) rồi bấm lại để cưỡi thú cưỡi
  async function equipAndMountOffhand() {
    if (!bot || !bot.inventory) return;

    const offhandItem = bot.inventory.slots[OFFHAND_SLOT];
    if (!offhandItem) {
      log("[CƯỠI] Không thấy vật phẩm thú cưỡi ở ô tay phụ (Slot 45)!");
      return;
    }

    try {
      bot.inventory.requiresConfirmation = false;
      log(`[CƯỠI] Phát hiện vật phẩm tay phụ (${offhandItem.name}). Đang bấm tháo ra...`);
      await bot.clickWindow(OFFHAND_SLOT, 0, 0);
      await sleep(500);

      if (!bot) return;
      log("[CƯỠI] Đang bấm đặt lại vào ô tay phụ để cưỡi thú cưỡi...");
      await bot.clickWindow(OFFHAND_SLOT, 0, 0);
      await sleep(500);
      log("[CƯỠI] Đã hoàn tất thao tác bấm ô tay phụ.");
    } catch (err) {
      log(`[CƯỠI] Lỗi khi thao tác ô tay phụ: ${err.message}`);
    }
  }

  // Kiểm tra nếu túi đồ đầy vàng -> gõ /doivang và chuột trái 2 lần vào Slot 14
  async function checkAndExchangeGoldIfFull() {
    if (!bot || !bot.inventory || isExchangingGold) return false;

    const emptySlots = getEmptyInventorySlots(bot);
    const invGold = countGoldInSlots(bot.inventory.slots, 9, 45);

    if (emptySlots > MIN_FREE_SLOTS_TO_EXCHANGE || invGold.totalAllGold < MIN_GOLD_COUNT_TO_EXCHANGE) {
      return false;
    }

    while ((isMoving || isCheckingGold) && bot) {
      await sleep(300);
    }
    if (!bot) return false;

    isExchangingGold = true;
    try {
      log(
        `[ĐỔI VÀNG] Túi đồ đầy vàng (Còn ${emptySlots}/36 ô trống, Tổng: ${formatStackText(invGold.totalAllGold)}). Đang gửi lệnh ${EXCHANGE_GOLD_COMMAND}...`
      );

      if (bot.currentWindow) {
        try { bot.closeWindow(bot.currentWindow); } catch (e) {}
        await sleep(350);
      }

      bot.chat(EXCHANGE_GOLD_COMMAND);
      const win = await waitForWindowOpen(bot, 4000);
      if (!win) {
        log(`[ĐỔI VÀNG] Không thấy bảng ${EXCHANGE_GOLD_COMMAND} mở lên!`);
        return false;
      }

      win.requiresConfirmation = false;
      await sleep(500); // Chờ các vật phẩm trong bảng Trạm Quy Đổi Vàng tải xong

      for (let i = 1; i <= EXCHANGE_CLICK_TIMES; i++) {
        if (!bot || !bot.currentWindow) break;
        win.requiresConfirmation = false;
        await bot.clickWindow(EXCHANGE_GOLD_SLOT, 0, 0); // Chuột trái vào Slot 14
        log(`[ĐỔI VÀNG] Đã bấm chuột trái lần ${i}/${EXCHANGE_CLICK_TIMES} vào Slot ${EXCHANGE_GOLD_SLOT}.`);
        await sleep(600);
      }

      if (bot && bot.currentWindow) {
        try { bot.closeWindow(bot.currentWindow); } catch (e) {}
      }
      await sleep(400);

      const newEmpty = getEmptyInventorySlots(bot);
      log(`[ĐỔI VÀNG] Hoàn tất! Số ô trống sau khi đổi: ${newEmpty}/36.`);
      return true;
    } catch (err) {
      log(`[ĐỔI VÀNG] Lỗi: ${err.message}`);
      return false;
    } finally {
      isExchangingGold = false;
    }
  }

  // Kiểm tra số stack vàng định kỳ mỗi 5 phút
  async function checkGoldInventory() {
    if (!bot || !bot.inventory || isCheckingGold) return;

    while ((isMoving || isExchangingGold) && bot) {
      await sleep(300);
    }
    if (!bot) return;

    isCheckingGold = true;
    try {
      const invResult = countGoldInSlots(bot.inventory.slots, 9, 46);
      log(`[KIỂM TRA VÀNG - TÚI ĐỒ] ${buildGoldReportString(invResult.counts)}`);

      if (CHECK_PV_COMMANDS.length > 0) {
        const grandTotals = { ...invResult.counts };

        for (const pvCmd of CHECK_PV_COMMANDS) {
          if (!bot) break;

          if (bot.currentWindow) {
            try { bot.closeWindow(bot.currentWindow); } catch (e) {}
            await sleep(300);
          }

          bot.chat(pvCmd);
          const win = await waitForWindowOpen(bot, 4000);
          if (!win) {
            log(`[KIỂM TRA VÀNG - ${pvCmd}] Không mở được kho!`);
            continue;
          }

          await sleep(500);
          const vaultEndSlot = typeof win.inventoryStart === "number" ? win.inventoryStart : 54;
          const pvResult = countGoldInSlots(win.slots, 0, vaultEndSlot);

          log(`[KIỂM TRA VÀNG - ${pvCmd}] ${buildGoldReportString(pvResult.counts)}`);

          for (const [k, v] of Object.entries(pvResult.counts)) {
            grandTotals[k] = (grandTotals[k] || 0) + v;
          }

          try { bot.closeWindow(win); } catch (e) {}
          await sleep(400);
        }

        log(`[TỔNG VÀNG TẤT CẢ KHO] ${buildGoldReportString(grandTotals)}`);
      }
    } catch (err) {
      log(`[KIỂM TRA VÀNG] Lỗi: ${err.message}`);
    } finally {
      isCheckingGold = false;
    }

    // Sau khi kiểm tra xong, nếu thấy đầy vàng thì đổi luôn
    await checkAndExchangeGoldIfFull();
  }

  async function holdDirection(controlName, label) {
    if (!bot) return;
    log(`[DI CHUYỂN] Nhấn giữ ${label} (${MOVE_HOLD_MS / 1000}s)...`);
    bot.setControlState(controlName, true);
    await sleep(MOVE_HOLD_MS);
    if (!bot) return;
    bot.setControlState(controlName, false);
    await sleep(MOVE_GAP_MS);
  }

  async function runMovementCycle() {
    if (!bot || !bot.entity || isMoving || isCheckingGold || isExchangingGold) return;
    isMoving = true;

    try {
      log("[CHU KỲ 1 PHÚT] Bắt đầu chuỗi di chuyển 4 hướng...");
      await holdDirection("left", "qua trái (A)");
      await holdDirection("right", "qua phải (D)");
      await holdDirection("forward", "đi tới (W)");
      await holdDirection("back", "đi lùi (S)");
      log("[CHU KỲ 1 PHÚT] Đã hoàn thành. Chờ 1 phút cho lần tiếp theo...");
    } catch (err) {
      log(`[DI CHUYỂN] Lỗi: ${err.message}`);
    } finally {
      if (bot) bot.clearControlStates();
      isMoving = false;
    }

    // Kiểm tra ngay sau mỗi lượt di chuyển 1 phút: nếu túi đầy vàng thì mở /doivang luôn
    await checkAndExchangeGoldIfFull();
  }

  async function startMainWorkflow() {
    if (hasStartedWorkflow || !bot) return;
    hasStartedWorkflow = true;

    await sleep(2500);
    if (!bot) return;

    await equipAndMountOffhand();

    const firstGoldTimer = setTimeout(() => {
      checkGoldInventory();
    }, 1500);
    timers.push(firstGoldTimer);

    const firstMoveTimer = setTimeout(() => {
      runMovementCycle();
    }, 3000);
    timers.push(firstMoveTimer);

    if (!moveInterval) {
      moveInterval = setInterval(() => {
        runMovementCycle();
      }, CYCLE_INTERVAL_MS);
    }

    if (!goldCheckInterval) {
      goldCheckInterval = setInterval(() => {
        checkGoldInventory();
      }, GOLD_CHECK_INTERVAL_MS);
    }
  }

  function doLogin(source) {
    if (!bot) return;
    const now = Date.now();
    if (now - lastLoginTime < 2000) return;
    lastLoginTime = now;

    bot.chat(`/login ${PASSWORD}`);
    log(`[AUTO-LOGIN - ${source}] Đã gửi lệnh đăng nhập.`);
    startMainWorkflow();
  }

  // 1. Vào server -> Tự động đăng nhập và kích hoạt quy trình
  bot.once("spawn", () => {
    log("Đã vào server thành công.");
    const loginTimer = setTimeout(() => {
      if (!hasStartedWorkflow) {
        doLogin("SPAWN");
      }
    }, 3000);
    timers.push(loginTimer);
  });

  // 2. Theo dõi chat
  bot.on("messagestr", (message) => {
    const msg = message.trim();
    if (!msg) return;

    const lower = msg.toLowerCase();

    if (
      lower.includes("/login") ||
      lower.includes("vui lòng đăng nhập") ||
      lower.includes("vui long dang nhap") ||
      lower.includes("chưa đăng nhập")
    ) {
      doLogin("CHAT");
    }

    if (lower.includes("already logged in") || lower.includes("đăng nhập thành công")) {
      startMainWorkflow();
    }

    if (lower.includes("đang cưỡi") || lower.includes("dang cuoi")) {
      log(`[SERVER] ${msg}`);
    }
  });

  // 3. Nếu chết -> Tự hồi sinh -> Chờ 3s gửi /home tuonglai -> Chờ 3s bấm lại ô tay phụ để cưỡi thú
  bot.on("death", () => {
    log(`Bot bị chết! Đang hồi sinh và chuẩn bị quay về ${DEATH_HOME_COMMAND}...`);
    if (bot) bot.clearControlStates();
    try {
      bot.respawn();
    } catch (e) {}

    const homeTimer = setTimeout(() => {
      if (bot) {
        bot.chat(DEATH_HOME_COMMAND);
        log(`[AUTO-HOME] Đã gửi lệnh: ${DEATH_HOME_COMMAND}`);

        const remountTimer = setTimeout(() => {
          equipAndMountOffhand();
        }, 3000);
        timers.push(remountTimer);
      }
    }, 3000);
    timers.push(homeTimer);
  });

  // 4. Tự động kết nối lại sau 7 giây nếu bị văng
  bot.on("kicked", (reason) => {
    const reasonStr = typeof reason === "object" ? JSON.stringify(reason) : reason;
    log(`Bị kick: ${reasonStr}`);
  });

  bot.on("error", (err) => {
    log(`Lỗi: ${err.message}`);
  });

  bot.on("end", (reason) => {
    log(`Mất kết nối (${reason || "Không rõ"}). Kết nối lại sau 7 giây...`);
    clearAllTimers();
    bot = null;

    if (!isReconnecting) {
      isReconnecting = true;
      setTimeout(() => createBot(), 7000);
    }
  });
}

createBot();