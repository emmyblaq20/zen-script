// trade/threeHours.js - Smart 3Hours Strategy Execution Module

import puppeteer from "puppeteer";
import { loginAndNavigateToTrade, safeClick } from "../login.js";
import { sendStageReport, sendErrorReport } from "../report.js";

const MAX_INJECT_USD = 50;
const MIN_INJECT_USD = 10;
const MAX_CLAIM_PASSES = 15;
const MAX_INVEST_PASSES = 20;

async function ensureThreeHoursTab(page) {
  const durationTabs = await page.$$(".trade-dur");
  for (const tab of durationTabs) {
    const text = await page.evaluate((el) => el.innerText.trim(), tab);
    if (text.toUpperCase().includes("3")) {
      const isActive = await page.evaluate((el) => {
        const bg = window.getComputedStyle(el).backgroundColor;
        return (
          el.classList.contains("trade-dur--on") ||
          el.classList.contains("active") ||
          (bg !== "rgba(0, 0, 0, 0)" && bg !== "transparent")
        );
      }, tab);

      if (!isActive) {
        console.log("🔄 [3HOURS TRADE] Tapping 3Hours tab...");
        await safeClick(page, tab);
        await new Promise((res) => setTimeout(res, 1000));
      }
      return true;
    }
  }
  return false;
}

async function readAvailableBalance(page) {
  return await page.evaluate(() => {
    const balanceNode = document.querySelector(".trade-inject-balance__num");
    if (!balanceNode) return 0;
    const cleaned = balanceNode.innerText.replace(/[^0-9.]/g, "").trim();
    return parseFloat(cleaned) || 0;
  });
}

async function claimAllSettlements(page) {
  let claimsCount = 0;

  while (claimsCount < MAX_CLAIM_PASSES) {
    console.log(`💰 [3HOURS CLAIM] Scanning for active settlements (Pass #${claimsCount + 1})...`);

    const settlementHandle =
      (await page.$(".uit-order-lists__receive-btn-text")) ||
      (await page.$(".trade-pos__claim")) ||
      (await page.$(".uit-order-lists__receive-btn"));

    if (!settlementHandle) {
      console.log("ℹ️ [3HOURS CLAIM] No active settlement available. Stopping claim loop.");
      break;
    }

    console.log("🎯 [3HOURS CLAIM] Settlement detected! Tapping claim button...");
    await safeClick(page, settlementHandle);
    await new Promise((res) => setTimeout(res, 1500));

    let confirmed = false;
    const confirmBtnHandle = await page.$(".btnConfirm");

    if (confirmBtnHandle) {
      await safeClick(page, confirmBtnHandle);
      confirmed = true;
      console.log("✅ [3HOURS CLAIM] Settlement modal confirmed!");
    } else {
      confirmed = await page.evaluate(() => {
        const btn =
          document.querySelector(".btnConfirm") ||
          Array.from(document.querySelectorAll("uni-view")).find(
            (el) =>
              el.classList.contains("btnConfirm") ||
              (el.innerText && el.innerText.trim().toUpperCase() === "CONFIRM")
          );
        if (btn) {
          ["pointerdown", "touchstart", "mousedown", "pointerup", "touchend", "mouseup", "click"].forEach((evt) => {
            btn.dispatchEvent(new Event(evt, { bubbles: true, cancelable: true }));
          });
          return true;
        }
        return false;
      });

      if (confirmed) {
        console.log("✅ [3HOURS CLAIM] Modal confirmed via inner tree fallback!");
      }
    }

    if (!confirmed) {
      console.warn("⚠️ [3HOURS CLAIM] Confirm button did not trigger; stopping claim loop to avoid hang.");
      break;
    }

    claimsCount++;
    console.log(`⏳ [3HOURS CLAIM] Claim #${claimsCount} completed. Waiting for site refresh...`);
    // Wait for Uni-App page refresh / DOM reload after claiming
    await page.waitForNavigation({ waitUntil: "domcontentloaded", timeout: 8000 }).catch(() => {});
    await new Promise((res) => setTimeout(res, 4000));
  }

  return claimsCount;
}

export async function runThreeHoursTrade() {
  const stageName = "3Hours Standard";
  const STEEL_API_KEY = process.env.STEEL_API_KEY;

  if (!STEEL_API_KEY) {
    console.error("❌ [3HOURS TRADE] STEEL_API_KEY missing.");
    await sendErrorReport(stageName, "STEEL_API_KEY missing.");
    return;
  }

  let browser = null;
  let page = null;

  try {
    console.log("🚀 [3HOURS TRADE] Connecting to Steel.dev browser...");
    browser = await puppeteer.connect({
      browserWSEndpoint: `wss://connect.steel.dev?apiKey=${STEEL_API_KEY}`
    });

    page = await loginAndNavigateToTrade(browser);

    // 1. Run full recursive claim loop until nothing is left to claim
    const claimsCount = await claimAllSettlements(page);

    // 2. Check starting balance post-claims; exit immediately if nothing to claim and < $10
    const initialBalance = await readAvailableBalance(page);
    if (claimsCount === 0 && initialBalance < MIN_INJECT_USD) {
      console.log(`🛑 [3HOURS TRADE] Nothing to claim and balance ($${initialBalance.toFixed(2)}) < $${MIN_INJECT_USD}. Stopping immediately.`);
      await sendStageReport({
        stageName,
        claimsCount: 0,
        initialBalance,
        reinvested: 0,
        tradesPlaced: 0,
        finalBalance: initialBalance
      });
      return;
    }

    // 3. Smart Reinvestment Loop: inject up to $50 per order while available balance >= $10
    let totalReinvested = 0;
    let tradesPlaced = 0;

    while (tradesPlaced < MAX_INVEST_PASSES) {
      await ensureThreeHoursTab(page);

      const currentBalance = await readAvailableBalance(page);
      if (currentBalance < MIN_INJECT_USD) {
        console.log(`🛑 [3HOURS TRADE] Balance ($${currentBalance.toFixed(2)}) is below $${MIN_INJECT_USD} minimum. Stopping reinvestment.`);
        break;
      }

      const amountToInject = Math.min(Math.floor(currentBalance), MAX_INJECT_USD);
      console.log(`🚀 [3HOURS TRADE] Pass #${tradesPlaced + 1}: Injecting $${amountToInject} USD (Available: $${currentBalance.toFixed(2)})...`);

      const numberInputHandle = await page.$("input.uni-input-input");
      if (!numberInputHandle) {
        throw new Error("Injection input field ('input.uni-input-input') not found.");
      }

      await numberInputHandle.click({ clickCount: 3 });
      await numberInputHandle.type(amountToInject.toString(), { delay: 100 });
      await page.evaluate((el) => {
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
      }, numberInputHandle);

      await new Promise((res) => setTimeout(res, 1200));

      const confirmHandle = await page.$("uni-button.trade-submit");
      if (!confirmHandle) {
        throw new Error("Confirm Injection button ('uni-button.trade-submit') not found in DOM.");
      }

      await safeClick(page, confirmHandle);
      totalReinvested += amountToInject;
      tradesPlaced++;
      console.log(`🎉 [3HOURS TRADE] Order #${tradesPlaced} placed for $${amountToInject} USD!`);

      // Wait for order submission and balance update before checking next chunk
      await new Promise((res) => setTimeout(res, 8000));
    }

    const finalBalance = await readAvailableBalance(page);

    await sendStageReport({
      stageName,
      claimsCount,
      initialBalance,
      reinvested: totalReinvested,
      tradesPlaced,
      finalBalance
    });
  } catch (err) {
    console.error("❌ [3HOURS TRADE ERROR]:", err.message);
    await sendErrorReport(stageName, err.message);
  } finally {
    if (browser) {
      await browser.disconnect();
      console.log("🔒 [3HOURS TRADE] Disconnected cleanly.\n");
    }
  }
}
