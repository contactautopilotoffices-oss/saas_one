#pragma once

/**
 * LovyanGFX panel definition for the Waveshare ESP32-S3-Touch-LCD-7B (7", 1024x600, RGB565).
 *
 * ---------------------------------------------------------------------------
 * VERIFY BEFORE THE FIRST FLASH
 * ---------------------------------------------------------------------------
 * These pins are Waveshare's published map for the 7" ESP32-S3 panels. Waveshare revises these
 * boards, and the 7 / 7B / 7C variants differ. If the screen stays black or shows garbage,
 * diff this against your board's own wiki page before changing anything else -- a wrong RGB pin
 * shows as a scrambled panel, never as a crash.
 *
 *   Wiki: https://www.waveshare.com/wiki/ESP32-S3-Touch-LCD-7B
 *
 * Note what is NOT here: the backlight. On these boards it hangs off the CH422G I/O expander
 * (EXIO2), not a GPIO, which is why the sketch drives it over I2C instead. Guides that tell you
 * to set "backlight GPIO 2" are misreading EXIO2 as GPIO2.
 *
 * Also note GPIO19/20 are deliberately absent: on the ESP32-S3 those are the native USB D-/D+
 * lines. Any guide that puts touch I2C on 19/20 breaks the USB port.
 */

/*
 * Touch is OFF because an I2C scan of this board found no GT911 at either 0x5D or 0x14, with
 * the reset performed both ways, while the IO expander at 0x24 answered every time. The touch
 * controller is not on the bus — almost certainly the non-touch variant of this board.
 * Set to 1 only on a unit whose scan actually finds the controller.
 */
#ifndef PANEL_ENABLE_TOUCH
#define PANEL_ENABLE_TOUCH 0
#endif

#define LGFX_USE_V1
#include <LovyanGFX.hpp>

/*
 * LovyanGFX.hpp alone does NOT bring in the RGB panel classes — without these two, Bus_RGB and
 * Panel_RGB are not types and the whole file fails to compile. The library's own board configs
 * under src/lgfx_user/ include them exactly like this.
 */
#include <lgfx/v1/platforms/esp32s3/Panel_RGB.hpp>
#include <lgfx/v1/platforms/esp32s3/Bus_RGB.hpp>

class LGFX_Waveshare7B : public lgfx::LGFX_Device {
    lgfx::Bus_RGB _bus;
    lgfx::Panel_RGB _panel;
    lgfx::Touch_GT911 _touch;

public:
    LGFX_Waveshare7B(void)
    {
        {
            auto cfg = _panel.config();
            cfg.memory_width = 1024;
            cfg.memory_height = 600;
            cfg.panel_width = 1024;
            cfg.panel_height = 600;
            cfg.offset_x = 0;
            cfg.offset_y = 0;
            _panel.config(cfg);
        }

        {
            /* The 1024x600x16bpp framebuffer is ~1.2MB, so it must live in PSRAM.
               This is why the board must be set to OPI PSRAM in the IDE. */
            auto cfg = _panel.config_detail();
            cfg.use_psram = 1;
            _panel.config_detail(cfg);
        }

        {
            auto cfg = _bus.config();
            cfg.panel = &_panel;

            /* RGB565, LSB first: d0-d4 blue, d5-d10 green, d11-d15 red. */
            cfg.pin_d0 = 14; /* B0 */
            cfg.pin_d1 = 38; /* B1 */
            cfg.pin_d2 = 18; /* B2 */
            cfg.pin_d3 = 17; /* B3 */
            cfg.pin_d4 = 10; /* B4 */

            cfg.pin_d5 = 39; /* G0 */
            cfg.pin_d6 = 0;  /* G1 */
            cfg.pin_d7 = 45; /* G2 */
            cfg.pin_d8 = 48; /* G3 */
            cfg.pin_d9 = 47; /* G4 */
            cfg.pin_d10 = 21; /* G5 */

            cfg.pin_d11 = 1;  /* R0 */
            cfg.pin_d12 = 2;  /* R1 */
            cfg.pin_d13 = 42; /* R2 */
            cfg.pin_d14 = 41; /* R3 */
            cfg.pin_d15 = 40; /* R4 */

            cfg.pin_henable = 5;
            cfg.pin_vsync = 3;
            cfg.pin_hsync = 46;
            cfg.pin_pclk = 7;
            /*
             * Waveshare's own 7B demo (examples/Arduino rgb_lcd_port.cpp): 30MHz pixel clock,
             * hsync 162/152/48, vsync 45/13/3. The values here previously came from the 800x480
             * non-B board and were wrong for this panel.
             */
            /* 24MHz rather than 30: Waveshare document it as the fallback when the picture
               tears, and LovyanGFX drives the framebuffer straight from PSRAM with no bounce
               buffer, so it has less bandwidth headroom than their ESP-IDF demo. */
            /*
             * 20MHz with trimmed blanking (below) gives ~25Hz refresh.
             *
             * The earlier 30MHz ghosted: LovyanGFX scans the framebuffer straight out of PSRAM
             * with no bounce buffer, unlike Waveshare's ESP-IDF demo, so it starves at high
             * pixel clocks. But simply lowering the clock made it flicker instead, because
             * Waveshare's very large blanking (362 h, 61 v) dropped refresh to ~17Hz.
             *
             * Trimming the blanking raises refresh AND lowers bandwidth at once.
             */
            cfg.freq_write = 16000000;

            /*
             * CAREFUL: LovyanGFX stores every porch as int8_t, so anything over 127 silently
             * wraps negative. Waveshare's own 162/152 become -94/-104, which destroys the
             * horizontal timing while lcd.init() still returns true — the panel lights up and
             * shows a washed-out frame with dark edges, which is maddening to diagnose.
             *
             * Same total horizontal blanking as Waveshare (362), split so every value fits.
             */
            cfg.hsync_polarity = 0;
            cfg.hsync_pulse_width = 120;
            cfg.hsync_back_porch = 122;
            cfg.hsync_front_porch = 120;

            cfg.vsync_polarity = 0;
            cfg.vsync_pulse_width = 45;
            cfg.vsync_back_porch = 13;
            cfg.vsync_front_porch = 3;

            cfg.pclk_active_neg = 1;
            cfg.de_idle_high = 0;
            cfg.pclk_idle_high = 0;

            _bus.config(cfg);
        }

        _panel.setBus(&_bus);

        {
            /*
             * GT911 capacitive touch, 5-point, on the same I2C pins as the CH422G expander.
             *
             * The sketch drives the CH422G with Arduino's Wire on port 0, so the touch gets
             * port 1 on the same two pins. Electrically that is one bus with two controllers:
             * fine here because the expander is only written at boot and on a backlight change,
             * while touch is polled. IF TOUCH NEVER RESPONDS, this is the first thing to try:
             * move it to i2c_port 0 and set bus_shared = true.
             *
             * Note the pins: 8 and 9. Not 19/20 — those are the ESP32-S3's native USB D-/D+.
             */
            auto cfg = _touch.config();
            cfg.x_min = 0;
            cfg.x_max = 1023;
            cfg.y_min = 0;
            cfg.y_max = 599;
            cfg.pin_int = -1; /* polled; INT runs through the expander on this board */
            cfg.pin_rst = -1;
            cfg.bus_shared = true;
            cfg.offset_rotation = 0;
            cfg.i2c_port = 0;
            cfg.pin_sda = 8;
            cfg.pin_scl = 9;
            cfg.freq = 400000;
            /* GT911 answers on 0x5D or 0x14 depending on how it was strapped at reset. */
            cfg.i2c_addr = 0x5D;
            _touch.config(cfg);
#if PANEL_ENABLE_TOUCH
            _panel.setTouch(&_touch);
#endif
        }

        setPanel(&_panel);
    }
};
