#include "panel_hw.h"
#include "app_config.h"

#include <string.h>

#include "esp_log.h"
#include "driver/i2c.h"
#include "esp_lcd_panel_ops.h"
#include "esp_lcd_panel_rgb.h"
#include "esp_lcd_touch.h"
#include "esp_lcd_touch_gt911.h"
#include "esp_lvgl_port.h"

static const char *TAG = "panel";

static lv_display_t *s_display = NULL;
static lv_indev_t *s_touch_indev = NULL;
static esp_lcd_panel_handle_t s_panel = NULL;

/* ---------------------------------------------------------------- i2c */

static esp_err_t i2c_bus_init(void)
{
    const i2c_config_t cfg = {
        .mode = I2C_MODE_MASTER,
        .sda_io_num = APP_PIN_I2C_SDA,
        .scl_io_num = APP_PIN_I2C_SCL,
        .sda_pullup_en = GPIO_PULLUP_ENABLE,
        .scl_pullup_en = GPIO_PULLUP_ENABLE,
        .master.clk_speed = APP_I2C_HZ,
    };

    esp_err_t err = i2c_param_config(APP_I2C_PORT, &cfg);
    if (err != ESP_OK) return err;

    return i2c_driver_install(APP_I2C_PORT, cfg.mode, 0, 0, 0);
}

/* ---------------------------------------------------------------- backlight */

#if APP_USE_CH422G_BACKLIGHT
/*
 * The CH422G on these boards is addressed by writing a single output byte. We keep a shadow of
 * that byte because the chip cannot be read back -- clobbering it would also drop the LCD
 * reset and touch reset lines that share the expander.
 */
static uint8_t s_ch422g_shadow = 0xFF;

static esp_err_t ch422g_write(uint8_t value)
{
    return i2c_master_write_to_device(APP_I2C_PORT, APP_CH422G_I2C_ADDR, &value, 1,
                                      pdMS_TO_TICKS(100));
}
#endif

esp_err_t panel_hw_set_backlight(bool on)
{
#if APP_USE_CH422G_BACKLIGHT
    if (on) {
        s_ch422g_shadow |= (uint8_t)(1u << APP_CH422G_BACKLIGHT_BIT);
    } else {
        s_ch422g_shadow &= (uint8_t)~(1u << APP_CH422G_BACKLIGHT_BIT);
    }
    return ch422g_write(s_ch422g_shadow);
#elif APP_PIN_LCD_BACKLIGHT >= 0
    return gpio_set_level(APP_PIN_LCD_BACKLIGHT, on ? 1 : 0);
#else
    (void)on;
    return ESP_OK;
#endif
}

/* ---------------------------------------------------------------- rgb panel */

static esp_err_t rgb_panel_init(void)
{
    const esp_lcd_rgb_panel_config_t cfg = {
        .clk_src = LCD_CLK_SRC_DEFAULT,
        .data_width = 16,
        .bits_per_pixel = 16,
        /*
         * Two framebuffers in PSRAM. At 1024x600x16bpp each is ~1.2MB, which the N16R8's 8MB
         * PSRAM carries comfortably; this is what keeps the schedule redraw tear-free.
         */
        .num_fbs = 2,
        /* A bounce buffer keeps the RGB FIFO fed while LVGL writes PSRAM. */
        .bounce_buffer_size_px = APP_LCD_H_RES * 10,
        .dma_burst_size = 64,
        .hsync_gpio_num = APP_PIN_LCD_HSYNC,
        .vsync_gpio_num = APP_PIN_LCD_VSYNC,
        .de_gpio_num = APP_PIN_LCD_DE,
        .pclk_gpio_num = APP_PIN_LCD_PCLK,
        .disp_gpio_num = APP_PIN_LCD_DISP_EN,
        .data_gpio_nums = {
            APP_PIN_LCD_B0, APP_PIN_LCD_B1, APP_PIN_LCD_B2, APP_PIN_LCD_B3, APP_PIN_LCD_B4,
            APP_PIN_LCD_G0, APP_PIN_LCD_G1, APP_PIN_LCD_G2, APP_PIN_LCD_G3, APP_PIN_LCD_G4,
            APP_PIN_LCD_G5,
            APP_PIN_LCD_R0, APP_PIN_LCD_R1, APP_PIN_LCD_R2, APP_PIN_LCD_R3, APP_PIN_LCD_R4,
        },
        .timings = {
            .pclk_hz = APP_LCD_PCLK_HZ,
            .h_res = APP_LCD_H_RES,
            .v_res = APP_LCD_V_RES,
            .hsync_back_porch = APP_LCD_HSYNC_BACK_PORCH,
            .hsync_front_porch = APP_LCD_HSYNC_FRONT_PORCH,
            .hsync_pulse_width = APP_LCD_HSYNC_PULSE_WIDTH,
            .vsync_back_porch = APP_LCD_VSYNC_BACK_PORCH,
            .vsync_front_porch = APP_LCD_VSYNC_FRONT_PORCH,
            .vsync_pulse_width = APP_LCD_VSYNC_PULSE_WIDTH,
            .flags.pclk_active_neg = true,
        },
        .flags.fb_in_psram = true,
    };

    esp_err_t err = esp_lcd_new_rgb_panel(&cfg, &s_panel);
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "esp_lcd_new_rgb_panel: %s", esp_err_to_name(err));
        return err;
    }

    err = esp_lcd_panel_reset(s_panel);
    if (err != ESP_OK) return err;

    return esp_lcd_panel_init(s_panel);
}

/* ---------------------------------------------------------------- touch */

static esp_err_t touch_init(void)
{
    const esp_lcd_panel_io_i2c_config_t io_cfg = ESP_LCD_TOUCH_IO_I2C_GT911_CONFIG();
    esp_lcd_panel_io_handle_t io = NULL;

    esp_err_t err = esp_lcd_new_panel_io_i2c((esp_lcd_i2c_bus_handle_t)APP_I2C_PORT, &io_cfg, &io);
    if (err != ESP_OK) {
        ESP_LOGW(TAG, "touch io: %s", esp_err_to_name(err));
        return err;
    }

    const esp_lcd_touch_config_t touch_cfg = {
        .x_max = APP_LCD_H_RES,
        .y_max = APP_LCD_V_RES,
        .rst_gpio_num = APP_PIN_TOUCH_RST,
        .int_gpio_num = APP_PIN_TOUCH_INT,
        .flags = {
            .swap_xy = 0,
            .mirror_x = 0,
            .mirror_y = 0,
        },
    };

    esp_lcd_touch_handle_t touch = NULL;
    err = esp_lcd_touch_new_i2c_gt911(io, &touch_cfg, &touch);
    if (err != ESP_OK) {
        ESP_LOGW(TAG, "gt911: %s", esp_err_to_name(err));
        return err;
    }

    const lvgl_port_touch_cfg_t lv_touch = {
        .disp = s_display,
        .handle = touch,
    };

    s_touch_indev = lvgl_port_add_touch(&lv_touch);
    return s_touch_indev != NULL ? ESP_OK : ESP_FAIL;
}

/* ---------------------------------------------------------------- init */

esp_err_t panel_hw_init(void)
{
    ESP_ERROR_CHECK(i2c_bus_init());

    /* Keep the backlight off until the first frame is drawn, so no one sees boot noise. */
    panel_hw_set_backlight(false);

    ESP_ERROR_CHECK(rgb_panel_init());

    const lvgl_port_cfg_t port_cfg = {
        .task_priority = 4,
        .task_stack = 8192,
        .task_affinity = -1,
        .timer_period_ms = 5,
        .task_max_sleep_ms = 500,
    };
    ESP_ERROR_CHECK(lvgl_port_init(&port_cfg));

    lvgl_port_display_cfg_t disp_cfg = {
        .panel_handle = s_panel,
        .buffer_size = APP_LCD_H_RES * APP_LCD_V_RES,
        .double_buffer = true,
        .hres = APP_LCD_H_RES,
        .vres = APP_LCD_V_RES,
        .monochrome = false,
        .color_format = LV_COLOR_FORMAT_RGB565,
        .flags = {
            .buff_dma = false,
            .buff_spiram = true,
            /* Direct mode: LVGL draws straight into the panel framebuffers. */
            .direct_mode = true,
        },
    };

    const lvgl_port_display_rgb_cfg_t rgb_cfg = {
        .flags = {
            .bb_mode = true,
            .avoid_tearing = true,
        },
    };

    s_display = lvgl_port_add_disp_rgb(&disp_cfg, &rgb_cfg);
    if (s_display == NULL) {
        ESP_LOGE(TAG, "lvgl_port_add_disp_rgb failed");
        return ESP_FAIL;
    }

    /*
     * Touch is not required for a display-only panel: if the digitizer is missing or the board
     * revision wires it differently, log it and carry on showing the schedule.
     */
    if (touch_init() != ESP_OK) {
        ESP_LOGW(TAG, "touch unavailable; continuing display-only");
    }

    ESP_LOGI(TAG, "panel ready (%dx%d)", APP_LCD_H_RES, APP_LCD_V_RES);
    return ESP_OK;
}

lv_display_t *panel_hw_display(void)
{
    return s_display;
}
