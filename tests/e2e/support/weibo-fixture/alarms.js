import { wakeSchedule } from "./publishSchedule.js";
import { restoreCollection, wakeCollection } from "./collectionSchedule.js";

chrome.alarms.onAlarm.addListener(wakeSchedule);
chrome.alarms.onAlarm.addListener(wakeCollection);
chrome.runtime.onStartup.addListener(restoreCollection);
chrome.runtime.onInstalled.addListener(restoreCollection);
