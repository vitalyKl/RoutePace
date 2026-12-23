local _, RP = ...

-- UI strings are written in English in the code; translations register here
-- with the English text as the key (same convention as MDT / Dodotank).
RP.translations = {}

RP.translations.ruRU = {
  ["%d/%d pulls"] = "%d/%d пуллов",
  ["Route done"] = "маршрут пройден",
  ["Mobs killed"] = "Убито мобов",
  ["Plan now"] = "План сейчас",
  ["after this pull"] = "после этого пула",
  ["%.1f%% MISSING"] = "−%.1f%% недобрано",
  ["%.1f%% behind"] = "%.1f%% позади",
  ["+%.1f%% ahead"] = "+%.1f%% впереди",
  -- Route deviation (RouteProgress). The ahead/behind wording above is kept
  -- for the time-based benchmark pace (reserved, spec 4.1.5).
  ["%.1f%% under plan"] = "%.1f%% ниже плана",
  ["+%.1f%% over plan"] = "+%.1f%% сверх плана",
  ["on plan"] = "по плану",
  ["%s over"] = "перебор %s",
  ["Prediction"] = "Прогноз",
  ["timer"] = "таймер",
  ["No MDT route found for this dungeon."] = "Маршрут MDT для этого подземелья не найден.",
  ["No key timer"] = "Нет таймера ключа",
  ["Route pace needs season data - regenerate SeasonData.lua."] = "Нет данных сезона — перегенерируйте SeasonData.lua.",
  ["Routes:"] = "Маршруты:",
  ["(current)"] = "(текущий)",
  ["Route set."] = "Маршрут выбран.",
  ["No such route number."] = "Нет маршрута с таким номером.",
  ["Progress HUD toggled."] = "HUD прогресса переключён.",
  ["Live progress reset."] = "Живой прогресс сброшен.",
  ["Toggle the progress HUD"] = "Переключить HUD прогресса",
  ["Open settings"] = "Открыть настройки",
  ["HUD locked (click-through)."] = "HUD заблокирован (сквозной для кликов).",
  ["HUD unlocked."] = "HUD разблокирован.",
  ["Commands:"] = "Команды:",
  ["Drag the HUD with the left button; right-click opens settings."] = "Тяните HUD левой кнопкой; правый клик — настройки.",
  ["test mode"] = "тестовый режим",
  ["Settings"] = "Настройки",
  ["Show HUD"] = "Показывать HUD",
  ["Scale"] = "Масштаб",
  ["Opacity"] = "Прозрачность",
  ["Lock (click-through)"] = "Блокировать (сквозной для кликов)",
  ["Lines"] = "Линии",
  ["Mobs bar"] = "Полоса убитых мобов",
  ["Plan line"] = "Строка плана",
  ["Timer line"] = "Строка таймера",
  ["Prediction line"] = "Строка прогноза",
  ["Reset position"] = "Сбросить позицию",
  ["Close"] = "Закрыть",
  ["No dungeon detected."] = "Подземелье не определено.",
  ["Dungeon detection ambiguous."] = "Не удалось однозначно определить подземелье.",
  ["Run history"] = "История забегов",
  ["No runs in history."] = "История забегов пуста.",
  ["Bloodlust plan:"] = "План Bloodlust:",
  ["Clear"] = "Очистить",
  ["Not set - e.g. 5, 12"] = "не задан — например 5, 12",
  ["No valid pulls."] = "Нет корректных пуллов.",
  ["Bloodlust on pulls: %s"] = "Bloodlust на пуллах: %s",
  ["Ticks on the bar show where Bloodlust starts."] = "Тики на полосе показывают, где начинается Bloodlust.",
  ["no active run"] = "нет активного забега",
  ["dungeon=%s route=%s kills=%d/%d offset=%s current=%d"] = "подземелье=%s маршрут=%s убито=%d/%d смещение=%s текущий пул=%d",
}

local current = {}
RP.L = setmetatable({}, {
  __index = function(_, key) return current[key] or key end,
})

function RP:SetLanguage(code)
  if not code or code == "auto" then code = GetLocale() end
  current = RP.translations[code] or {}
end