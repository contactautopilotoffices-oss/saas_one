/**
 * Autopilot — Meeting Room Door Panel
 * Waveshare ESP32-S3-Touch-LCD-7B (7", 1024x600)
 *
 * Display-only. This sketch never writes anything: it polls one read-only endpoint and draws the
 * room's day. A panel in a corridor has no signed-in user, so it is given no power to book,
 * cancel or change anything.
 *
 *   GET /api/public/room-display/<roomId>
 *
 * The server is also the clock. The payload carries `now_min` (minutes past midnight IST), and
 * the sketch ticks forward from that with millis() between polls, so there is no NTP, no
 * timezone config and no RTC to drift.
 *
 * Layout mirrors frontend/components/meeting-rooms/RoomDisplayScreen.tsx at the same
 * coordinates, so the panel and a browser show the same screen.
 *
 * Libraries (Library Manager):
 *   - LovyanGFX    by lovyan03
 *   - ArduinoJson  by Benoit Blanchon  (v7)
 *
 * Board settings are in README.md. PSRAM MUST be set to OPI.
 */

#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <ArduinoJson.h>
#include <Wire.h>
#include <Preferences.h>
#include "panel_types.h"
#include "autopilot_logo.h"
#include "lgfx_waveshare_7b.h"

/*
 * THE CRASH FIX.
 *
 * setup() and loop() run on the Arduino "loopTask", whose stack is 8KB by default. The TLS
 * handshake in httpGetJson() needs several KB of that on its own -- mbedTLS is stack hungry.
 *
 * fetchState() sits directly above it in the call chain and reserves its whole frame up front,
 * including a 24-element Row array (~2.6KB) and a RoomState (~1.4KB). Together with the URL
 * buffer that is roughly 4.2KB gone before mbedTLS has asked for anything, which overflowed
 * the 8KB stack and panicked the chip the instant the handshake started.
 *
 * The symptom was a reset loop that always died on the same line -- "fetch: starting HTTPS
 * GET" -- and esp_reset_reason() reporting PANIC rather than BROWNOUT.
 *
 * Two independent guards, because a stack overflow is silent until it is fatal:
 *   1. this macro, which doubles the ceiling, and
 *   2. moving those two big locals to static storage (see fetchState), which is what actually
 *      removed the regression -- the 24-row array arrived with the row-windowing change and
 *      was never run on hardware before now.
 */
SET_LOOP_TASK_STACK_SIZE(16 * 1024);

/* ========================= CONFIGURE THESE ========================= */

static const char *WIFI_SSID = "Worksquare";   /* 2.4GHz only */
static const char *WIFI_PASS = "Worksquare@123";

/* Your app's origin. No trailing slash. */
static const char *SERVER_BASE = "https://fms-dev-saas-one.vercel.app";

/*
 * meeting_rooms.id for the room this panel hangs outside. One value per panel.
 *
 * The panel boots straight to this room's schedule. There is no on-screen picker, because the
 * boards in use have no touch controller — an I2C scan found nothing at either GT911 address
 * while the IO expander answered fine. Get the id from Meeting Rooms -> the room ->
 * Door Panel Setup, or from meeting_rooms.id directly.
 */
static const char *ROOM_ID = "cec91edb-5804-49ee-90e0-951ca8e0e2e4";

/* =================================================================== */

static const uint32_t POLL_MS = 30000;

/* ---- geometry: keep in step with RoomDisplayScreen.tsx ---- */
static const int SCREEN_W = 1024;
static const int SCREEN_H = 600;
static const int TOPBAR_H = 62;
static const int LEFT_W = 320;
static const int ROW_PITCH = 56;
static const int ROW_H = 50;
static const int ROWS_TOP = 148;

LGFX_Waveshare7B lcd;

/* ---- palette (matches the web screen) ---- */
static uint16_t C_BG_RIGHT, C_BG_LEFT, C_TOPBAR, C_TEXT, C_DIM, C_FAINT;
static uint16_t C_BUSY, C_BUSY_SOFT, C_FREE, C_FREE_SOFT, C_NEXT, C_INK, C_HAIR, C_ROWBG;

static void initPalette()
{
    /*
     * Tuned for this panel rather than for a monitor.
     *
     * The web design's near-black (#0B0F12) reads as mid-blue on a 7" TN panel with a lit
     * backlight: its black level is poor, so anything close to black floats. Using true black
     * for the backdrop gives the panel its full contrast range, and the accents are pushed to
     * fully saturated values so they read as "lit" from across a corridor rather than pastel.
     */
    C_BG_RIGHT  = lcd.color565(0x00, 0x00, 0x00); /* true black: best contrast this panel has */
    C_BG_LEFT   = lcd.color565(0x0C, 0x10, 0x14);
    C_TOPBAR    = lcd.color565(0x00, 0x00, 0x00);
    C_TEXT      = lcd.color565(0xFF, 0xFF, 0xFF);
    C_DIM       = lcd.color565(0xA8, 0xB2, 0xBA); /* was 0x8A949C — too grey to read at distance */
    C_FAINT     = lcd.color565(0x76, 0x82, 0x8A);
    C_BUSY      = lcd.color565(0xFF, 0x7A, 0x00); /* fully saturated orange, no white in it */
    C_BUSY_SOFT = lcd.color565(0x3A, 0x1E, 0x00);
    C_FREE      = lcd.color565(0x00, 0xE5, 0x7A); /* vivid green */
    C_FREE_SOFT = lcd.color565(0x00, 0x2E, 0x18);
    C_NEXT      = lcd.color565(0x2E, 0x8B, 0xFF); /* vivid blue for UP NEXT */
    C_INK       = lcd.color565(0x1A, 0x0C, 0x00); /* text on orange */
    C_HAIR      = lcd.color565(0x26, 0x2E, 0x34);
    C_ROWBG     = lcd.color565(0x11, 0x16, 0x1A);
}

/* ========================= model ========================= */

static RoomState g_state;
static bool g_haveData = false;
static uint8_t g_failures = 0;
static int g_lastDrawnMin = -1;

static PickerRoom g_rooms[MAX_PICKER_ROOMS];
static uint8_t g_roomCount = 0;
static char g_propertyName[48] = "";

/* The room this panel is assigned to (its door), and the one currently on screen. */
static char g_homeRoomId[40] = "";
static char g_viewRoomId[40] = "";

static Screen g_screen = SCREEN_PICKER;

/* Overlay room list on top of the schedule. */
static bool g_menuOpen = false;

/* Millis when the view wandered off the home room; 0 when at home. */
static uint32_t g_awaySince = 0;
static const uint32_t AUTO_RETURN_MS = 60000;

/* ---- NVS: remembers which door this panel is on across reboots ---- */
static Preferences g_prefs;

static void loadAssignedRoom()
{
    g_prefs.begin("doorpanel", true);
    String saved = g_prefs.getString("roomId", "");
    g_prefs.end();
    strlcpy(g_homeRoomId, saved.c_str(), sizeof(g_homeRoomId));
}

static void saveAssignedRoom(const char *id)
{
    g_prefs.begin("doorpanel", false);
    g_prefs.putString("roomId", id);
    g_prefs.end();
    strlcpy(g_homeRoomId, id, sizeof(g_homeRoomId));
}

static void clearAssignedRoom()
{
    g_prefs.begin("doorpanel", false);
    g_prefs.remove("roomId");
    g_prefs.end();
    g_homeRoomId[0] = '\0';
}

/* Server clock, carried forward locally between polls. */
static int g_serverNowMin = 0;
static uint32_t g_syncMillis = 0;

static int localNowMin()
{
    if (!g_haveData) return 0;
    uint32_t elapsed = (millis() - g_syncMillis) / 60000UL;
    return (g_serverNowMin + (int)elapsed) % 1440;
}

/**
 * "Wednesday 25 November" -> "Wed 25 Nov".
 *
 * The server sends the full form, which is right for a browser but runs past the right-hand
 * column on the panel and clips mid-word. Abbreviating here keeps the API unchanged.
 */
static void shortDate(const char *full, char *out, size_t outSz)
{
    char day[16] = "", month[16] = "";
    int date = 0;
    if (!full || sscanf(full, "%15s %d %15s", day, &date, month) != 3) {
        strlcpy(out, full ? full : "", outSz);
        return;
    }
    day[3] = 0; /* truncate to a 3-letter abbreviation */
    month[3] = 0; /* truncate to a 3-letter abbreviation */
    snprintf(out, outSz, "%s %d %s", day, date, month);
}

/**
 * "18:00" -> "6:00 PM". Indian offices read 12-hour on signage, and a door panel is signage.
 * `out` needs 10 bytes.
 */
static void to12h(const char *hhmm, char *out, size_t outSz)
{
    int h = 0, m = 0;
    if (!hhmm || sscanf(hhmm, "%d:%d", &h, &m) != 2) {
        strlcpy(out, hhmm ? hhmm : "", outSz);
        return;
    }
    const char *period = (h >= 12) ? "PM" : "AM";
    int h12 = h % 12;
    if (h12 == 0) h12 = 12;
    snprintf(out, outSz, "%d:%02d %s", h12, m, period);
}

/* ========================= IO expander / backlight ========================= */
/*
 * The backlight, the LCD reset and the touch reset all hang off an I/O expander on I2C, not off
 * GPIOs. Waveshare call it IO_EXTENSION in their driver; the part is a CH422G.
 *
 * Every write is TWO bytes to address 0x24: {register, value}.
 *   register 0x02 = pin mode   (0xFF = all EXIO pins are outputs)
 *   register 0x03 = output byte
 * EXIO1 touch reset, EXIO2 backlight, EXIO3 LCD reset, EXIO4 SD CS, EXIO5 USB/CAN select.
 *
 * An earlier version of this file wrote a single bare byte to 0x24 and then to 0x38 — an address
 * their driver never touches. The backlight never came on and the panel looked dead. Values here
 * now match waveshareteam/ESP32-S3-Touch-LCD-7B examples/Arduino io_extension.cpp.
 *
 * The chip cannot be read back, so the output byte is shadowed: writing a bare value would drop
 * the reset lines along with the backlight.
 */
static const uint8_t IOEXT_ADDR = 0x24;
static const uint8_t IOEXT_REG_MODE = 0x02;
static const uint8_t IOEXT_REG_OUTPUT = 0x03;
static const uint8_t EXIO_BACKLIGHT = 2;
static const uint8_t EXIO_TOUCH_RESET = 1;
/* The GT911's interrupt line. Only driven during reset, to pick the I2C address. */
static const int PIN_TOUCH_INT = 4;
static uint8_t g_exioShadow = 0xFF;

static void ioextWrite(uint8_t reg, uint8_t value)
{
    Wire.beginTransmission(IOEXT_ADDR);
    Wire.write(reg);
    Wire.write(value);
    Wire.endTransmission();
}

static void ch422gBegin()
{
    Wire.begin(8, 9, 400000); /* SDA 8, SCL 9 — NOT 19/20, those are native USB */
    delay(50);
    ioextWrite(IOEXT_REG_MODE, 0xFF); /* all EXIO pins to output */
    delay(20);
    /* All high: backlight on, LCD and touch resets released. */
    g_exioShadow = 0xFF;
    ioextWrite(IOEXT_REG_OUTPUT, g_exioShadow);
    delay(100);
}

/*
 * Reset the GT911 into a known I2C address.
 *
 * The chip samples its INT pin as reset is released: INT low selects address 0x5D, INT high
 * selects 0x14. Its reset line is on the expander (EXIO1), so this has to be done by hand before
 * LovyanGFX tries to talk to it — without it the touch controller never answers and taps do
 * nothing, while the display works perfectly.
 */
static void gt911Reset()
{
    pinMode(PIN_TOUCH_INT, OUTPUT);
    digitalWrite(PIN_TOUCH_INT, LOW); /* -> address 0x5D, which matches the panel config */

    g_exioShadow &= (uint8_t)~(1u << EXIO_TOUCH_RESET);
    ioextWrite(IOEXT_REG_OUTPUT, g_exioShadow);
    delay(20);

    g_exioShadow |= (uint8_t)(1u << EXIO_TOUCH_RESET);
    ioextWrite(IOEXT_REG_OUTPUT, g_exioShadow);
    delay(120); /* the GT911 needs ~50ms after reset before it will answer */

    pinMode(PIN_TOUCH_INT, INPUT);
}

static void backlight(bool on)
{
    if (on) g_exioShadow |= (uint8_t)(1u << EXIO_BACKLIGHT);
    else    g_exioShadow &= (uint8_t)~(1u << EXIO_BACKLIGHT);
    ioextWrite(IOEXT_REG_OUTPUT, g_exioShadow);
}

/* ========================= drawing helpers ========================= */

static void drawLogo(int x, int y, int h)
{
    /* The Autopilot mark, straight from autopilot-logo-white.svg:
       outer triangle (0,40)(16,0)(32,40), with the notch (8,40)(16,16)(24,40) punched out.
       Drawn geometrically so there is no image to flash. */
    float s = (float)h / 40.0f;
    lcd.fillTriangle(x, y + h, x + (int)(16 * s), y, x + (int)(32 * s), y + h, C_TEXT);
    lcd.fillTriangle(x + (int)(8 * s), y + h, x + (int)(16 * s), y + (int)(16 * s),
                     x + (int)(24 * s), y + h, C_TOPBAR);
}

static void textAt(int x, int y, const char *s, uint16_t colour, const lgfx::IFont *font,
                   float size = 1.0f)
{
    lcd.setFont(font);
    lcd.setTextSize(size);
    lcd.setTextColor(colour);
    lcd.setTextDatum(textdatum_t::top_left);
    lcd.drawString(s, x, y);
}

static void textRight(int x, int y, const char *s, uint16_t colour, const lgfx::IFont *font,
                      float size = 1.0f)
{
    lcd.setFont(font);
    lcd.setTextSize(size);
    lcd.setTextColor(colour);
    lcd.setTextDatum(textdatum_t::top_right);
    lcd.drawString(s, x, y);
}

/** Truncates with an ellipsis so a long tenant name cannot run off the panel. */
static void textClipped(int x, int y, const char *s, int maxW, uint16_t colour,
                        const lgfx::IFont *font, float size = 1.0f)
{
    lcd.setFont(font);
    lcd.setTextSize(size);
    if (lcd.textWidth(s) <= maxW) {
        textAt(x, y, s, colour, font, size);
        return;
    }
    char buf[64];
    strlcpy(buf, s, sizeof(buf));
    int len = strlen(buf);
    while (len > 1) {
        buf[--len] = '\0';
        char probe[68];
        snprintf(probe, sizeof(probe), "%s…", buf);
        if (lcd.textWidth(probe) <= maxW) {
            textAt(x, y, probe, colour, font, size);
            return;
        }
    }
    textAt(x, y, "…", colour, font, size);
}

static void drawBadge(int rightX, int y, const char *label, uint16_t bg, uint16_t fg)
{
    lcd.setFont(&fonts::FreeSansBold9pt7b);
    lcd.setTextSize(1.0f);
    int w = lcd.textWidth(label) + 20;
    int h = 24;
    int x = rightX - w;
    lcd.fillRoundRect(x, y, w, h, h / 2, bg);
    lcd.setTextColor(fg);
    lcd.setTextDatum(textdatum_t::middle_center);
    lcd.drawString(label, x + w / 2, y + h / 2);
}

/* ========================= screen sections ========================= */

static void drawTopBar()
{
    lcd.fillRect(0, 0, SCREEN_W, TOPBAR_H, C_TOPBAR);
    lcd.drawFastHLine(0, TOPBAR_H - 1, SCREEN_W, C_HAIR);

    /*
     * The real brand lockup, drawn from an embedded PNG rather than primitives + text.
     * The mark IS the "A", and the wordmark uses a typeface the built-in fonts cannot match,
     * so a drawn approximation looked wrong and doubled the letter A.
     */
    const int logoX = 28;
    const int logoY = (TOPBAR_H - AUTOPILOT_LOGO_H) / 2;
    lcd.drawPng(AUTOPILOT_LOGO_PNG, sizeof(AUTOPILOT_LOGO_PNG), logoX, logoY);

    int x = logoX + AUTOPILOT_LOGO_W + 18;

    if (g_state.propertyName[0]) {
        lcd.drawFastVLine(x, 20, 22, C_HAIR);
        x += 16;
        /* Leave room for the ROOMS chip and the Live indicator on the right. */
        int avail = (SCREEN_W - 250) - x;
        if (avail > 60) {
            textClipped(x, 22, g_state.propertyName, avail, C_DIM, &fonts::FreeSans12pt7b);
        }
    }

    /* ROOMS tap target — keep in step with headerRoomsHit(). */
    if (g_screen == SCREEN_SCHEDULE && g_roomCount > 1) {
        lcd.fillRoundRect(SCREEN_W - 230, 16, 110, 30, 8, C_ROWBG);
        textAt(SCREEN_W - 212, 23, "ROOMS", C_DIM, &fonts::FreeSansBold9pt7b);
    }

    bool live = g_failures == 0;
    lcd.fillCircle(SCREEN_W - 104, TOPBAR_H / 2, 4, live ? C_FREE : C_BUSY);
    textAt(SCREEN_W - 92, 24, live ? "Live" : "Offline", C_FAINT, &fonts::FreeSans9pt7b);
}

/* Status pill geometry — shared by the full redraw and the pulse in loop(). */
static const int PILL_X = 24;
static const int PILL_Y = 176;
static const int PILL_W = LEFT_W - 48;
static const int PILL_H = 52;

/**
 * The IN USE / AVAILABLE pill.
 *
 * `k` scales the fill brightness from 0 to 1 so loop() can breathe it slowly. A pulsing block
 * of colour is read as "occupied" from down a corridor well before anyone parses the words.
 * AVAILABLE does not pulse: a free room should be calm, and movement would pull the eye to a
 * panel that has nothing to say.
 */
static void drawStatusPill(float k)
{
    if (k < 0.0f) k = 0.0f;
    if (k > 1.0f) k = 1.0f;

    uint16_t fill;
    if (g_state.busy) {
        fill = lcd.color565((uint8_t)(0xFF * k), (uint8_t)(0x7A * k), 0x00);
    } else {
        fill = C_FREE_SOFT;
    }

    lcd.fillRoundRect(PILL_X, PILL_Y, PILL_W, PILL_H, 12, fill);
    lcd.fillCircle(PILL_X + 22, PILL_Y + PILL_H / 2, 5, g_state.busy ? C_INK : C_FREE);
    textAt(PILL_X + 40, PILL_Y + 15, g_state.busy ? "IN USE" : "AVAILABLE",
           g_state.busy ? C_INK : C_FREE, &fonts::FreeSansBold12pt7b);

    char rightLabel[24] = "";
    if (g_state.busy && g_state.hasCurrent) {
        snprintf(rightLabel, sizeof(rightLabel), "%d min left", g_state.curEndsInMin);
    } else if (g_state.freeForMin > 0) {
        snprintf(rightLabel, sizeof(rightLabel), "%d min free", g_state.freeForMin);
    } else {
        strlcpy(rightLabel, "rest of day", sizeof(rightLabel));
    }
    textRight(PILL_X + PILL_W - 16, PILL_Y + 19, rightLabel, g_state.busy ? C_INK : C_FREE,
              &fonts::FreeSansBold9pt7b);
}

static void drawLeftPanel()
{
    lcd.fillRect(0, TOPBAR_H, LEFT_W, SCREEN_H - TOPBAR_H, C_BG_LEFT);
    lcd.drawFastVLine(LEFT_W - 1, TOPBAR_H, SCREEN_H - TOPBAR_H, C_HAIR);

    const int x = 24;
    const int w = LEFT_W - 48;

    /* Says plainly that this is not the room the panel is mounted outside. */
    /*
     * Vertical rhythm. The 24pt room name is ~33px tall and the 18pt name ~25px, so each block
     * needs clear air after it; the previous values left 9px under the room name and then
     * ~160px of dead space at the bottom of the column.
     */
    int nameY = 90;
    if (g_awaySince) {
        lcd.fillRoundRect(x, 74, w, 26, 6, C_ROWBG);
        textAt(x + 10, 79, "VIEWING ANOTHER ROOM", C_NEXT, &fonts::FreeSansBold9pt7b);
        nameY = 112;
    }

    textClipped(x, nameY, g_state.roomName, w, C_TEXT, &fonts::FreeSansBold24pt7b);
    if (g_state.metaLine[0]) {
        textClipped(x, nameY + 46, g_state.metaLine, w, C_FAINT, &fonts::FreeSans9pt7b);
    }

    drawStatusPill(1.0f);

    /* Who has it, or what is next */
    if (g_state.busy && g_state.hasCurrent) {
        textAt(x, 256, "BOOKED BY", C_FAINT, &fonts::FreeSans9pt7b);
        textClipped(x, 280, g_state.curBookedBy, w, C_TEXT, &fonts::FreeSansBold18pt7b);

        /* Company and note each only take a line when the booking actually carries one. */
        int y = 320;
        if (g_state.curCompany[0]) {
            textClipped(x, y, g_state.curCompany, w, C_DIM, &fonts::FreeSans12pt7b);
            y += 30;
        }
        if (g_state.curComment[0]) {
            textClipped(x, y, g_state.curComment, w, C_DIM, &fonts::FreeSans12pt7b);
            y += 28;
        }
        y += 8; /* air before the time range */

        char range[20];
        char cs[10], ce[10];
        to12h(g_state.curStart, cs, sizeof(cs));
        to12h(g_state.curEnd, ce, sizeof(ce));
        snprintf(range, sizeof(range), "%s to %s", cs, ce);
        textAt(x, y, range, C_TEXT, &fonts::FreeSansBold12pt7b);

        /* Progress through the meeting */
        const int barY = y + 38;
        lcd.fillRoundRect(x, barY, w, 7, 3, C_HAIR);
        int filled = (w * g_state.curPct) / 100;
        if (filled > 0) lcd.fillRoundRect(x, barY, filled, 7, 3, C_BUSY);

        textAt(x, barY + 18, cs, C_FAINT, &fonts::FreeSans9pt7b);
        textRight(x + w, barY + 18, ce, C_FAINT, &fonts::FreeSans9pt7b);
    } else {
        textAt(x, 256, "FREE UNTIL", C_FAINT, &fonts::FreeSans9pt7b);
        char ns[10];
        to12h(g_state.nextStart, ns, sizeof(ns));
        textAt(x, 280, g_state.hasNext ? ns : "End of day", C_TEXT,
               &fonts::FreeSansBold18pt7b);
        if (g_state.hasNext) {
            char then[64];
            snprintf(then, sizeof(then), "Then %s", g_state.nextBookedBy);
            textClipped(x, 324, then, w, C_DIM, &fonts::FreeSans12pt7b);
            if (g_state.nextCompany[0]) {
                textClipped(x, 354, g_state.nextCompany, w, C_FAINT, &fonts::FreeSans9pt7b);
            }
        }
    }

    textAt(x, SCREEN_H - 44, "Book in the Autopilot app", C_FAINT, &fonts::FreeSans9pt7b);
}

static void drawClock()
{
    char buf[12]; /* "12:30 PM" needs 9; keep headroom */
    int m = localNowMin();
    char hhmm[8];
    snprintf(hhmm, sizeof(hhmm), "%02d:%02d", m / 60, m % 60);
    to12h(hhmm, buf, sizeof(buf));

    /* Repaint only the clock's own box so the minute tick costs nothing. */
    lcd.fillRect(SCREEN_W - 300, 74, 272, 52, C_BG_RIGHT);
    textRight(SCREEN_W - 28, 74, buf, C_TEXT, &fonts::FreeSansBold24pt7b, 1.3f);
    g_lastDrawnMin = m;
}

static void drawRow(const Row &row, int y)
{
    const int x = 348;
    const int w = SCREEN_W - 28 - x;

    bool isNow = !row.isFree && row.state == 1;
    bool isDone = !row.isFree && row.state == 0;

    lcd.fillRoundRect(x, y, w, ROW_H, 8, isNow ? C_BUSY_SOFT : C_ROWBG);
    if (isNow) lcd.fillRect(x, y + 4, 3, ROW_H - 8, C_BUSY);

    uint16_t timeCol = isNow ? C_BUSY : (row.isFree ? C_FREE : (isDone ? C_FAINT : C_DIM));
    uint16_t titleCol = row.isFree ? C_FREE : (isDone ? C_FAINT : C_TEXT);

    /* Time, stacked on two lines so long tenant names get the width. */
    char line1[16];
    char rs[10], re[10];
    to12h(row.start, rs, sizeof(rs));
    to12h(row.end, re, sizeof(re));
    snprintf(line1, sizeof(line1), "%s to", rs);
    textAt(x + 16, y + 8, line1, timeCol, &fonts::FreeSansBold9pt7b);
    textAt(x + 16, y + 28, re, timeCol, &fonts::FreeSansBold9pt7b);

    /*
     * "12:30 PM to" runs to roughly 95px at this size, starting 16px in. The column was 112,
     * which left about 3px before the name — the two read as one block. 132 gives a real gap.
     */
    const int timeColW = 132;
    int titleX = x + timeColW;
    int titleMax = w - timeColW - 112;

    /* With a company or a note, the name moves up to make room for a second line. */
    if (row.sub[0]) {
        textClipped(titleX, y + 7, row.text, titleMax, titleCol, &fonts::FreeSansBold12pt7b);
        textClipped(titleX, y + 29, row.sub, titleMax, isDone ? C_FAINT : C_DIM,
                    &fonts::FreeSans9pt7b);
    } else {
        textClipped(titleX, y + 16, row.text, titleMax, titleCol, &fonts::FreeSansBold12pt7b);
    }

    if (isNow) {
        drawBadge(x + w - 16, y + 13, "NOW", C_BUSY, C_INK);
    } else if (!row.isFree && row.state == 2) {
        drawBadge(x + w - 16, y + 13, "UP NEXT", C_NEXT, C_TEXT);
    } else if (isDone) {
        textRight(x + w - 16, y + 18, "Done", C_FAINT, &fonts::FreeSans9pt7b);
    }
}

static void drawRightPanel()
{
    lcd.fillRect(LEFT_W, TOPBAR_H, SCREEN_W - LEFT_W, SCREEN_H - TOPBAR_H, C_BG_RIGHT);

    textAt(348, 78, "TODAY", C_FAINT, &fonts::FreeSans9pt7b);
    char shortDay[24];
    shortDate(g_state.dateLabel, shortDay, sizeof(shortDay));
    textAt(348, 102, shortDay, C_TEXT, &fonts::FreeSansBold18pt7b);
    drawClock();

    if (g_state.rowCount == 0) {
        textAt(348, 240, "Nothing booked today", C_FAINT, &fonts::FreeSansBold18pt7b);
        textAt(348, 276, "The room is free all day", C_FAINT, &fonts::FreeSans12pt7b);
        return;
    }

    for (uint8_t i = 0; i < g_state.rowCount; i++) {
        drawRow(g_state.rows[i], ROWS_TOP + i * ROW_PITCH);
    }

    /* Say plainly that the day continues past the bottom of the screen. */
    if (g_state.moreAfter > 0) {
        char more[48];
        snprintf(more, sizeof(more), "+%d more later today", (int)g_state.moreAfter);
        textAt(348, ROWS_TOP + g_state.rowCount * ROW_PITCH + 6, more, C_FAINT,
               &fonts::FreeSans9pt7b);
    }
}

static void drawAll()
{
    drawTopBar();
    drawLeftPanel();
    drawRightPanel();
}

static void drawMessage(const char *title, const char *detail)
{
    lcd.fillScreen(C_BG_RIGHT);
    drawTopBar();
    lcd.setTextDatum(textdatum_t::middle_center);
    lcd.setFont(&fonts::FreeSansBold18pt7b);
    lcd.setTextSize(1.0f);
    lcd.setTextColor(C_TEXT);
    lcd.drawString(title, SCREEN_W / 2, SCREEN_H / 2 - 16);
    lcd.setFont(&fonts::FreeSans12pt7b);
    lcd.setTextColor(C_DIM);
    lcd.drawString(detail, SCREEN_W / 2, SCREEN_H / 2 + 22);
}

/* ========================= network ========================= */

static void connectWifi()
{
    WiFi.mode(WIFI_STA);
    WiFi.begin(WIFI_SSID, WIFI_PASS);

    uint32_t startedAt = millis();
    while (WiFi.status() != WL_CONNECTED && millis() - startedAt < 20000) {
        delay(250);
    }
}

/* Last failure reason, shown on screen. Positive = HTTP status, negative = client error. */
static int g_lastHttpCode = 0;
/* Why the JSON failed to parse, when the HTTP call itself was fine. */
static const char *g_lastJsonErr = "";
static int g_lastBodyLen = 0;

/** One GET, parsed into `doc`. Shared by the schedule feed and the room list. */
static bool httpGetJson(const char *url, JsonDocument &doc)
{
    if (WiFi.status() != WL_CONNECTED) {
        connectWifi();
        if (WiFi.status() != WL_CONNECTED) return false;
    }

    WiFiClientSecure client;
    /*
     * The feed is public and read-only and the panel sends no credentials, so an unverified
     * TLS session leaks nothing. It does mean someone on the network could serve a FAKE
     * schedule. When you want that closed too, replace this with:
     *     client.setCACert(YOUR_ROOT_CA_PEM);
     */
    client.setInsecure();
    /*
     * Generous timeouts. A TLS handshake to a CDN from this chip can take several seconds, and
     * 10s end-to-end was marginal — it produced intermittent HTTPC_ERROR_READ_TIMEOUT (-11)
     * with an empty body after a connection that had otherwise succeeded.
     */
    client.setTimeout(20000);
    client.setHandshakeTimeout(20);

    HTTPClient http;
    if (!http.begin(client, url)) {
        g_lastHttpCode = -99; /* could not even construct the request */
        return false;
    }
    http.setTimeout(20000);
    /* Vercel answers some paths with a 308 to the canonical host; follow it. */
    http.setFollowRedirects(HTTPC_STRICT_FOLLOW_REDIRECTS);
    /*
     * Ask for an uncompressed body. Vercel gzips by default, and HTTPClient does not inflate —
     * ArduinoJson would be handed gzip bytes and fail with HTTP 200 already recorded, which is
     * a genuinely confusing combination to debug.
     */
    http.addHeader("Accept-Encoding", "identity");

    int code = http.GET();
    g_lastHttpCode = code;
    if (code != 200) {
        http.end();
        return false;
    }

    /*
     * Read the body into a String first rather than parsing the stream. Chunked transfer
     * encoding and stream timeouts both make stream parsing fail in ways that look like
     * malformed JSON.
     */
    String body = http.getString();
    http.end();

    g_lastBodyLen = body.length();

    DeserializationError err = deserializeJson(doc, body);
    g_lastJsonErr = err ? err.c_str() : "";
    return !err;
}

static bool fetchState(const char *roomId)
{
    char url[192];
    snprintf(url, sizeof(url), "%s/api/public/room-display/%s", SERVER_BASE, roomId);

    JsonDocument doc;
    if (!httpGetJson(url, doc)) return false;

    /* Build into a local copy so a half-parsed payload never reaches the screen. */
    /* static for the same reason (~1.4KB). It must be cleared explicitly: a static is zeroed
       once at startup, not on every call, so "= {}" here would leave last poll's values. */
    static RoomState s;
    memset(&s, 0, sizeof(s));
    s.freeForMin = -1;

    JsonObject room = doc["room"];
    if (room.isNull()) return false;

    strlcpy(s.roomName, room["name"] | "", sizeof(s.roomName));
    strlcpy(s.metaLine, room["meta_line"] | "", sizeof(s.metaLine));
    strlcpy(s.propertyName, room["property_name"] | "", sizeof(s.propertyName));
    if (s.roomName[0] == '\0') return false;

    strlcpy(s.dateLabel, doc["date_label"] | "", sizeof(s.dateLabel));
    s.nowMin = doc["now_min"] | 0;
    s.busy = strcmp(doc["state"] | "free", "busy") == 0;

    JsonObject cur = doc["current"];
    if (!cur.isNull()) {
        s.hasCurrent = true;
        strlcpy(s.curBookedBy, cur["booked_by"] | "Reserved", sizeof(s.curBookedBy));
        /* company and comment are null when absent; "" then means "draw nothing". */
        strlcpy(s.curCompany, cur["company"] | "", sizeof(s.curCompany));
        strlcpy(s.curComment, cur["comment"] | "", sizeof(s.curComment));
        strlcpy(s.curStart, cur["start"] | "", sizeof(s.curStart));
        strlcpy(s.curEnd, cur["end"] | "", sizeof(s.curEnd));
        s.curEndsInMin = cur["ends_in_min"] | 0;
        s.curPct = cur["elapsed_pct"] | 0;
    }

    JsonObject nxt = doc["next"];
    if (!nxt.isNull()) {
        s.hasNext = true;
        strlcpy(s.nextBookedBy, nxt["booked_by"] | "Reserved", sizeof(s.nextBookedBy));
        strlcpy(s.nextCompany, nxt["company"] | "", sizeof(s.nextCompany));
        strlcpy(s.nextStart, nxt["start"] | "", sizeof(s.nextStart));
    }

    if (!doc["free_for_min"].isNull()) s.freeForMin = doc["free_for_min"];

    /*
     * Parse the whole day, then choose which slice to show.
     *
     * Taking the first MAX_ROWS is wrong on a busy day: the morning's finished meetings fill
     * the screen and the ones people actually need are cut off. Instead keep the window that
     * starts at what is happening now, and say how many are left over.
     */
    /* static: ~2.6KB that must NOT sit on the loop task stack while mbedTLS is running.
       Safe because fetchState() is called from one place and is never reentrant. */
    static Row parsed[MAX_PARSED_ROWS];
    uint8_t nParsed = 0;

    JsonArray agenda = doc["agenda"];
    for (JsonObject r : agenda) {
        if (nParsed >= MAX_PARSED_ROWS) break;
        Row &row = parsed[nParsed];
        bool isFree = strcmp(r["kind"] | "booking", "free") == 0;
        row.isFree = isFree;
        strlcpy(row.start, r["start"] | "", sizeof(row.start));
        strlcpy(row.end, r["end"] | "", sizeof(row.end));
        strlcpy(row.text, isFree ? (r["label"] | "Free") : (r["booked_by"] | "Reserved"),
                sizeof(row.text));

        /* Second line: company, the booker's note, or both. Empty when neither is set. */
        row.sub[0] = 0;
        if (!isFree) {
            const char *company = r["company"] | "";
            const char *note = r["comment"] | "";
            if (company[0] && note[0]) {
                snprintf(row.sub, sizeof(row.sub), "%s - %s", company, note);
            } else if (company[0]) {
                strlcpy(row.sub, company, sizeof(row.sub));
            } else if (note[0]) {
                strlcpy(row.sub, note, sizeof(row.sub));
            }
        }

        const char *st = r["state"] | "upcoming";
        if (isFree) row.state = 3;
        else if (!strcmp(st, "done")) row.state = 0;
        else if (!strcmp(st, "now")) row.state = 1;
        else if (!strcmp(st, "next")) row.state = 2;
        else row.state = 3;

        nParsed++;
    }

    /*
     * Which rows matter when the day does not fit.
     *
     * Priority is simply "what has not happened yet": the meeting running now, then everything
     * still to come. Finished meetings are the first thing to drop — nobody standing at the
     * door needs to know the room was busy at 9am.
     *
     * The one exception is late in the day, when there is little left to show. Rather than
     * leave two thirds of the screen empty, backfill upwards with earlier rows so the panel
     * still reads as a full day.
     */
    uint8_t start = 0;
    if (nParsed > MAX_ROWS) {
        uint8_t firstLive = 0;
        while (firstLive < nParsed && !parsed[firstLive].isFree && parsed[firstLive].state == 0) {
            firstLive++;
        }

        uint8_t liveCount = (uint8_t)(nParsed - firstLive);
        if (liveCount >= MAX_ROWS) {
            start = firstLive; /* plenty still to come: show only that */
        } else {
            start = (uint8_t)(nParsed - MAX_ROWS); /* late in the day: backfill with earlier rows */
        }
    }

    for (uint8_t i = 0; i < MAX_ROWS && start + i < nParsed; i++) {
        s.rows[s.rowCount++] = parsed[start + i];
    }
    s.moreAfter = (uint8_t)(nParsed - (start + s.rowCount));

    g_state = s;
    g_serverNowMin = s.nowMin;
    g_syncMillis = millis();
    g_haveData = true;
    return true;
}

/* ========================= picker screen ========================= */

/* Three columns of room cards. Geometry is shared with the hit test below. */
static const int PICK_COLS = 3;
static const int PICK_X0 = 40;
static const int PICK_Y0 = 170;
static const int PICK_W = 300;
static const int PICK_H = 86;
static const int PICK_GAP = 14;

static void pickerCardRect(uint8_t i, int &x, int &y)
{
    x = PICK_X0 + (i % PICK_COLS) * (PICK_W + PICK_GAP);
    y = PICK_Y0 + (i / PICK_COLS) * (PICK_H + PICK_GAP);
}

static void drawPicker()
{
    lcd.fillScreen(C_BG_RIGHT);
    drawTopBar();

    textAt(40, 90, "Which room is this panel outside?", C_TEXT, &fonts::FreeSansBold18pt7b);
    textAt(40, 132, "Tap once. This panel remembers it.", C_FAINT, &fonts::FreeSans12pt7b);

    if (g_roomCount == 0) {
        textAt(40, 220, "No rooms found for this property", C_FAINT, &fonts::FreeSansBold12pt7b);
        textAt(40, 250, "Check ROOM_ID in the sketch", C_FAINT, &fonts::FreeSans9pt7b);
        return;
    }

    for (uint8_t i = 0; i < g_roomCount; i++) {
        int x, y;
        pickerCardRect(i, x, y);
        bool isHome = g_homeRoomId[0] && strcmp(g_rooms[i].id, g_homeRoomId) == 0;

        lcd.fillRoundRect(x, y, PICK_W, PICK_H, 12, isHome ? C_BUSY_SOFT : C_BG_LEFT);
        if (isHome) lcd.drawRoundRect(x, y, PICK_W, PICK_H, 12, C_BUSY);

        textClipped(x + 18, y + 16, g_rooms[i].name, PICK_W - 36, C_TEXT,
                    &fonts::FreeSansBold12pt7b);
        textClipped(x + 18, y + 50, g_rooms[i].meta, PICK_W - 36, C_FAINT, &fonts::FreeSans9pt7b);
    }
}

/** Which card a tap landed on, or -1. */
static int pickerHit(int tx, int ty)
{
    for (uint8_t i = 0; i < g_roomCount; i++) {
        int x, y;
        pickerCardRect(i, x, y);
        if (tx >= x && tx < x + PICK_W && ty >= y && ty < y + PICK_H) return i;
    }
    return -1;
}

/* ========================= room menu overlay ========================= */

static const int MENU_X = 660;
static const int MENU_Y = TOPBAR_H + 8;
static const int MENU_W = 330;
static const int MENU_ROW_H = 46;

static void drawMenu()
{
    int h = g_roomCount * MENU_ROW_H + 8;
    lcd.fillRoundRect(MENU_X, MENU_Y, MENU_W, h, 12, C_BG_LEFT);
    lcd.drawRoundRect(MENU_X, MENU_Y, MENU_W, h, 12, C_HAIR);

    for (uint8_t i = 0; i < g_roomCount; i++) {
        int y = MENU_Y + 4 + i * MENU_ROW_H;
        bool isCurrent = strcmp(g_rooms[i].id, g_viewRoomId) == 0;
        bool isHome = strcmp(g_rooms[i].id, g_homeRoomId) == 0;

        if (isCurrent) lcd.fillRect(MENU_X + 4, y, MENU_W - 8, MENU_ROW_H - 2, C_ROWBG);
        textClipped(MENU_X + 16, y + 13, g_rooms[i].name, MENU_W - 110,
                    isCurrent ? C_TEXT : C_DIM, &fonts::FreeSansBold12pt7b);
        if (isHome) {
            textRight(MENU_X + MENU_W - 16, y + 16, "THIS DOOR", C_FAINT, &fonts::FreeSans9pt7b);
        }
    }
}

static int menuHit(int tx, int ty)
{
    if (tx < MENU_X || tx > MENU_X + MENU_W) return -1;
    for (uint8_t i = 0; i < g_roomCount; i++) {
        int y = MENU_Y + 4 + i * MENU_ROW_H;
        if (ty >= y && ty < y + MENU_ROW_H) return i;
    }
    return -1;
}

/** The ROOMS tap target in the header. */
static bool headerRoomsHit(int tx, int ty)
{
    return ty < TOPBAR_H && tx > SCREEN_W - 230 && tx < SCREEN_W - 120;
}

/* ========================= arduino ========================= */

static void showRoom(const char *roomId)
{
    strlcpy(g_viewRoomId, roomId, sizeof(g_viewRoomId));
    g_awaySince = strcmp(roomId, g_homeRoomId) == 0 ? 0 : millis();

    if (fetchState(roomId)) {
        g_failures = 0;
        g_screen = SCREEN_SCHEDULE;
        lcd.fillScreen(C_BG_RIGHT);
        drawAll();
    } else {
        drawMessage("Cannot reach server", "Check SERVER_BASE and the network");
    }
}

void setup()
{
    Serial.begin(115200);
    delay(2000); /* USB CDC needs a moment before the first prints are visible */
    Serial.println();
    Serial.println("=== Autopilot door panel: boot ===");

    ch422gBegin();
    Serial.println("[1] CH422G init done");

    gt911Reset();
    Serial.println("[1b] GT911 reset into address 0x5D");

    initPalette();

    lcd.init();
    Serial.printf("[2] lcd.init done, panel %dx%d\n", lcd.width(), lcd.height());

    lcd.setRotation(0);
    lcd.fillScreen(C_BG_RIGHT);
    Serial.println("[3] screen filled");

    /* Backlight comes up only once there is a frame to look at. */
    backlight(true);
    Serial.println("[4] backlight on");

    /* A visible test pattern: if the panel works at all, this proves it before any network. */
    lcd.fillRect(0, 0, 200, 200, C_BUSY);
    lcd.fillRect(200, 0, 200, 200, C_FREE);
    lcd.fillRect(400, 0, 200, 200, C_TEXT);
    Serial.println("[5] test blocks drawn (orange / green / white, top-left)");
    delay(2000);

    loadAssignedRoom();

    drawMessage("Connecting", WIFI_SSID);
    connectWifi();
    Serial.printf("[6] wifi status=%d ip=%s\n", (int)WiFi.status(), WiFi.localIP().toString().c_str());

    if (WiFi.status() != WL_CONNECTED) {
        Serial.println("[!] wifi FAILED");
        drawMessage("No Wi-Fi", "Check the SSID and password in the sketch");
        return;
    }

    drawMessage("Loading schedule", SERVER_BASE);

    /* One room, fixed at flash time. Straight to its schedule. */
    strlcpy(g_homeRoomId, ROOM_ID, sizeof(g_homeRoomId));
    g_screen = SCREEN_SCHEDULE;
    showRoom(ROOM_ID);
}

/**
 * One tap, debounced to the release edge so a held finger does not fire repeatedly.
 * Returns true and fills x/y once per touch, plus how long it was held.
 */
static bool readTap(int &x, int &y, uint32_t &heldMs)
{
    static bool wasDown = false;
    static uint32_t downAt = 0;
    static int lastX = 0, lastY = 0;

    uint16_t tx, ty;
    bool down = lcd.getTouch(&tx, &ty);

    if (down) {
        if (!wasDown) downAt = millis();
        wasDown = true;
        lastX = tx;
        lastY = ty;
        return false;
    }

    if (wasDown) {
        wasDown = false;
        x = lastX;
        y = lastY;
        heldMs = millis() - downAt;
        return true;
    }

    return false;
}

void loop()
{
    static uint32_t lastPoll = 0;

    /* ---- touch ---- */
    int tx, ty;
    uint32_t held;
    if (readTap(tx, ty, held)) {
        if (g_screen == SCREEN_PICKER) {
            int hit = pickerHit(tx, ty);
            if (hit >= 0) {
                saveAssignedRoom(g_rooms[hit].id);
                showRoom(g_rooms[hit].id);
            }
        } else if (g_menuOpen) {
            int hit = menuHit(tx, ty);
            g_menuOpen = false;
            if (hit >= 0) {
                showRoom(g_rooms[hit].id);
            } else {
                /* Tapped away: close the overlay by repainting underneath. */
                lcd.fillScreen(C_BG_RIGHT);
                drawAll();
            }
        } else if (headerRoomsHit(tx, ty)) {
            /* A long hold re-assigns which door this panel is on. */
            if (held >= 3000) {
                clearAssignedRoom();
                g_screen = SCREEN_PICKER;
                drawPicker();
            } else if (g_roomCount > 1) {
                g_menuOpen = true;
                drawMenu();
            }
        }
    }

    if (g_screen != SCREEN_SCHEDULE) {
        delay(50);
        return;
    }

    /*
     * Pulse the IN USE pill. A slow breath is read as "occupied" from down a corridor long
     * before anyone reads the word, and it costs one small rounded rect per step.
     */
    if (g_screen == SCREEN_SCHEDULE && g_haveData && g_state.busy && !g_menuOpen) {
        static uint32_t lastPulse = 0;
        static uint8_t phase = 0;
        if (millis() - lastPulse >= 90) {
            lastPulse = millis();
            phase = (uint8_t)((phase + 1) % 40); /* 40 steps x 90ms = a ~3.6s cycle */
            /* Triangle wave, so it eases in and out rather than snapping. */
            uint8_t tri = phase < 20 ? phase : (uint8_t)(40 - phase);
            drawStatusPill(0.55f + 0.45f * (tri / 20.0f));
        }
    }

    /* Cheap minute tick: repaint just the clock between polls. */
    if (g_haveData && !g_menuOpen && localNowMin() != g_lastDrawnMin) {
        drawClock();
    }

    /* A panel left showing another room misinforms everyone walking past. Go home. */
    if (g_awaySince && !g_menuOpen && millis() - g_awaySince >= AUTO_RETURN_MS) {
        showRoom(g_homeRoomId);
    }

    if (millis() - lastPoll >= POLL_MS) {
        lastPoll = millis();

        if (fetchState(g_viewRoomId)) {
            g_failures = 0;
            if (!g_menuOpen) drawAll();
        } else if (++g_failures >= 4) {
            /* Several misses running: say so rather than leave a stale day on the wall. */
            if (g_haveData) {
                drawTopBar();
            } else {
                drawMessage("Cannot reach server", "Retrying…");
            }
        }
    }

    delay(50);
}
