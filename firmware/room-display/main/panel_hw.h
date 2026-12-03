#pragma once

#include "esp_err.h"
#include "lvgl.h"

/**
 * Brings up the Waveshare ESP32-S3-Touch-LCD-7B: I2C, backlight, RGB panel, GT911 touch and
 * the LVGL port. After this returns ESP_OK the LVGL task is running and the UI may be built
 * (always inside lvgl_port_lock / lvgl_port_unlock).
 */
esp_err_t panel_hw_init(void);

/** The LVGL display created by panel_hw_init(), or NULL before it succeeds. */
lv_display_t *panel_hw_display(void);

/** Backlight on/off. Used to dim the corridor panel outside working hours. */
esp_err_t panel_hw_set_backlight(bool on);
