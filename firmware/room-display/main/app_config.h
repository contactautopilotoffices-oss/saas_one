#pragma once

/**
 * Meeting-room door panel -- board + deployment configuration.
 *
 * Target: Waveshare ESP32-S3-Touch-LCD-7B
 *   - ESP32-S3-WROOM-1-N16R8 (16MB flash, 8MB PSRAM)
 *   - 7" IPS, 1024x600, parallel RGB565
 *   - GT911 capacitive touch over I2C (unused in v1: this build is display-only)
 *
 * ---------------------------------------------------------------------------
 * READ THIS BEFORE THE FIRST FLASH
 * ---------------------------------------------------------------------------
 * Every board-specific value in this file is pre-filled from Waveshare's published pin map for
 * the 7" ESP32-S3 panels, but Waveshare revises these boards and the 7 / 7B / 7C variants differ.
 * Diff this block against `waveshare_rgb_lcd_port.h` in the official ESP-IDF demo for YOUR board
 * revision before flashing. A wrong RGB pin shows as a scrambled or blank panel, not a crash.
 *
 *   Wiki: https://www.waveshare.com/wiki/ESP32-S3-Touch-LCD-7B
 *
 * Everything outside this file (polling, JSON, layout) is board-independent.
 */

/* ======================= Deployment ======================= */

/* Base URL of the Autopilot app. HTTPS in production. No trailing slash. */
#define APP_API_BASE_URL "https://app.autopilotoffices.com"

/*
 * Which room this panel is mounted outside: the `meeting_rooms.id` UUID.
 * Set per unit at provisioning time -- see README. Overridden by NVS key "room_id" when present,
 * so one firmware image can serve every room.
 */
#define APP_DEFAULT_ROOM_ID "00000000-0000-0000-0000-000000000000"

/* Wi-Fi. Overridden by NVS keys "wifi_ssid" / "wifi_pass" when present. */
#define APP_DEFAULT_WIFI_SSID ""
#define APP_DEFAULT_WIFI_PASS ""

/* Poll cadence. The server also returns poll_after_sec; the larger of the two wins. */
#define APP_POLL_SECONDS_MIN 15
#define APP_POLL_SECONDS_DEFAULT 30

/* After this many consecutive failed polls the screen says so instead of showing a stale day. */
#define APP_STALE_AFTER_FAILURES 4

/* HTTP */
#define APP_HTTP_TIMEOUT_MS 10000
#define APP_HTTP_RX_BUFFER 2048
/* Response cap. A 12-booking day is well under 4KB; this is headroom, not a target. */
#define APP_HTTP_MAX_RESPONSE 8192

/* ======================= Panel geometry ======================= */

#define APP_LCD_H_RES 1024
#define APP_LCD_V_RES 600

/* RGB panel timings (Waveshare 1024x600). */
#define APP_LCD_PCLK_HZ (21 * 1000 * 1000)
#define APP_LCD_HSYNC_BACK_PORCH 160
#define APP_LCD_HSYNC_FRONT_PORCH 160
#define APP_LCD_HSYNC_PULSE_WIDTH 10
#define APP_LCD_VSYNC_BACK_PORCH 23
#define APP_LCD_VSYNC_FRONT_PORCH 12
#define APP_LCD_VSYNC_PULSE_WIDTH 10

/* ======================= RGB data + sync pins ======================= */

#define APP_PIN_LCD_DE 5
#define APP_PIN_LCD_VSYNC 3
#define APP_PIN_LCD_HSYNC 46
#define APP_PIN_LCD_PCLK 7
#define APP_PIN_LCD_DISP_EN (-1) /* driven through the CH422G expander, not a direct GPIO */

/* RGB565: 5 red, 6 green, 5 blue, LSB first. */
#define APP_PIN_LCD_R0 1
#define APP_PIN_LCD_R1 2
#define APP_PIN_LCD_R2 42
#define APP_PIN_LCD_R3 41
#define APP_PIN_LCD_R4 40

#define APP_PIN_LCD_G0 39
#define APP_PIN_LCD_G1 0
#define APP_PIN_LCD_G2 45
#define APP_PIN_LCD_G3 48
#define APP_PIN_LCD_G4 47
#define APP_PIN_LCD_G5 21

#define APP_PIN_LCD_B0 14
#define APP_PIN_LCD_B1 38
#define APP_PIN_LCD_B2 18
#define APP_PIN_LCD_B3 17
#define APP_PIN_LCD_B4 10

/* ======================= I2C (touch + IO expander) ======================= */

#define APP_I2C_PORT 0
#define APP_PIN_I2C_SDA 8
#define APP_PIN_I2C_SCL 9
#define APP_I2C_HZ 400000

/* GT911 touch. Compiled in but not wired to any action in v1 (display-only). */
#define APP_PIN_TOUCH_INT (-1) /* via expander on this board; polled instead */
#define APP_PIN_TOUCH_RST (-1)

/*
 * Backlight.
 * On the Waveshare 7" boards the backlight is driven through the CH422G IO expander (EXIO2),
 * not a plain GPIO. If your revision wires it to a GPIO instead, set APP_USE_CH422G_BACKLIGHT
 * to 0 and put the pin in APP_PIN_LCD_BACKLIGHT.
 */
#define APP_USE_CH422G_BACKLIGHT 1
#define APP_CH422G_I2C_ADDR 0x24
#define APP_CH422G_BACKLIGHT_BIT 2
#define APP_PIN_LCD_BACKLIGHT (-1)

/* ======================= Brand palette ======================= */
/* Mirrors app/globals.css and frontend/components/meeting-rooms/RoomDisplayScreen.tsx. */

#define APP_COLOR_BG 0x111619
#define APP_COLOR_PANEL 0x161C20
#define APP_COLOR_HAIRLINE 0x242B30
#define APP_COLOR_TEXT 0xFFFFFF
#define APP_COLOR_TEXT_DIM 0x8A9499
#define APP_COLOR_TEXT_FAINT 0x5C666B
#define APP_COLOR_BRAND_SAND 0xAA895F /* --secondary */
#define APP_COLOR_FREE 0x3FA66A
#define APP_COLOR_BUSY 0xE0564F
#define APP_COLOR_WARN 0xE0A24F
