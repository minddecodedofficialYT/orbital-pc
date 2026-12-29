'use strict';

/**
 * Device presets (Mobile + Tablet + Desktop across IN/US/GB/DE/CA/AU/KR/GLOBAL),
 * Chromium spec-compliant clamping, and exact Orbital workflow presets.
 */

const CHROME_131_BRANDS = '"Google Chrome";v="131", "Chromium";v="131", "Not_A Brand";v="24"';
const DEFAULT_UA_FULL_VERSION = '131.0.6778.135';

function clampNavigatorDeviceMemoryGb(rawGb) {
  const value = Number(rawGb || 4);
  if (value <= 1) return 1;
  if (value <= 2) return 2;
  if (value <= 6) return 4;
  return 8;
}

const REGION_CATALOG = {
  IN: { country: 'IN', locale: 'en-IN', timezone: 'Asia/Kolkata', timezones: ['Asia/Kolkata'], lat: 28.6139, lon: 77.2090 },
  US: { country: 'US', locale: 'en-US', timezone: 'America/New_York', timezones: ['America/New_York', 'America/Chicago', 'America/Los_Angeles'], lat: 40.7128, lon: -74.0060 },
  GB: { country: 'GB', locale: 'en-GB', timezone: 'Europe/London', timezones: ['Europe/London'], lat: 51.5072, lon: -0.1276 },
  DE: { country: 'DE', locale: 'de-DE', timezone: 'Europe/Berlin', timezones: ['Europe/Berlin'], lat: 52.5200, lon: 13.4050 },
  CA: { country: 'CA', locale: 'en-CA', timezone: 'America/Toronto', timezones: ['America/Toronto', 'America/Vancouver'], lat: 43.6532, lon: -79.3832 },
  AU: { country: 'AU', locale: 'en-AU', timezone: 'Australia/Sydney', timezones: ['Australia/Sydney', 'Australia/Melbourne'], lat: -33.8688, lon: 151.2093 },
  KR: { country: 'KR', locale: 'ko-KR', timezone: 'Asia/Seoul', timezones: ['Asia/Seoul'], lat: 37.5665, lon: 126.9780 },
  JP: { country: 'JP', locale: 'ja-JP', timezone: 'Asia/Tokyo', timezones: ['Asia/Tokyo'], lat: 35.6762, lon: 139.6503 },
  SG: { country: 'SG', locale: 'en-SG', timezone: 'Asia/Singapore', timezones: ['Asia/Singapore'], lat: 1.3521, lon: 103.8198 },
  FR: { country: 'FR', locale: 'fr-FR', timezone: 'Europe/Paris', timezones: ['Europe/Paris'], lat: 48.8566, lon: 2.3522 },
  BR: { country: 'BR', locale: 'pt-BR', timezone: 'America/Sao_Paulo', timezones: ['America/Sao_Paulo'], lat: -23.5505, lon: -46.6333 },
  NL: { country: 'NL', locale: 'nl-NL', timezone: 'Europe/Amsterdam', timezones: ['Europe/Amsterdam'], lat: 52.3676, lon: 4.9041 },
};

const MOBILE_ANDROID_SCREENS = [
  [400, 880], [412, 916], [384, 856], [408, 888],
  [396, 872], [404, 892], [360, 800], [388, 860],
  [390, 864], [393, 873], [402, 874], [410, 889],
  [412, 915], [416, 924], [418, 904], [420, 933],
];

const DESKTOP_SCREENS = [
  [1280, 800], [1366, 768], [1440, 900], [1536, 864], [1920, 1080],
];

const DEVICE_PRESETS = [
  // --- IN ANDROID MOBILE (11) ---
  {
    id: 'mob_in_redmi_13c', name: 'Redmi 13C', category: 'MOBILE', regionAffinity: 'IN',
    userAgent: 'Mozilla/5.0 (Linux; Android 13; 23100RN82L) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.135 Mobile Safari/537.36',
    secChUa: CHROME_131_BRANDS, secChUaMobile: '?1', secChUaPlatform: '"Android"', secChUaPlatformVersion: '"13.0.0"', secChUaModel: '"23100RN82L"',
    webglVendor: 'ARM', webglRenderer: 'Mali-G52 MC2', deviceMemoryGb: 4, hardwareConcurrency: 8, dpr: 2.0, maxTouchPoints: 5, platform: 'Linux armv8l',
  },
  {
    id: 'mob_in_galaxy_a05', name: 'Samsung Galaxy A05', category: 'MOBILE', regionAffinity: 'IN',
    userAgent: 'Mozilla/5.0 (Linux; Android 14; SM-A055F) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.135 Mobile Safari/537.36',
    secChUa: CHROME_131_BRANDS, secChUaMobile: '?1', secChUaPlatform: '"Android"', secChUaPlatformVersion: '"14.0.0"', secChUaModel: '"SM-A055F"',
    webglVendor: 'ARM', webglRenderer: 'Mali-G52 MC2', deviceMemoryGb: 4, hardwareConcurrency: 8, dpr: 2.0, maxTouchPoints: 5, platform: 'Linux armv8l',
  },
  {
    id: 'mob_in_realme_c65', name: 'Realme C65 5G', category: 'MOBILE', regionAffinity: 'IN',
    userAgent: 'Mozilla/5.0 (Linux; Android 14; RMX3997) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.135 Mobile Safari/537.36',
    secChUa: CHROME_131_BRANDS, secChUaMobile: '?1', secChUaPlatform: '"Android"', secChUaPlatformVersion: '"14.0.0"', secChUaModel: '"RMX3997"',
    webglVendor: 'ARM', webglRenderer: 'Mali-G57 MC2', deviceMemoryGb: 4, hardwareConcurrency: 8, dpr: 2.25, maxTouchPoints: 5, platform: 'Linux armv8l',
  },
  {
    id: 'mob_in_poco_c65', name: 'POCO C65', category: 'MOBILE', regionAffinity: 'IN',
    userAgent: 'Mozilla/5.0 (Linux; Android 13; 2310FPCA4I) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.135 Mobile Safari/537.36',
    secChUa: CHROME_131_BRANDS, secChUaMobile: '?1', secChUaPlatform: '"Android"', secChUaPlatformVersion: '"13.0.0"', secChUaModel: '"2310FPCA4I"',
    webglVendor: 'ARM', webglRenderer: 'Mali-G52 MC2', deviceMemoryGb: 4, hardwareConcurrency: 6, dpr: 2.0, maxTouchPoints: 5, platform: 'Linux armv8l',
  },
  {
    id: 'mob_in_vivo_y18', name: 'Vivo Y18', category: 'MOBILE', regionAffinity: 'IN',
    userAgent: 'Mozilla/5.0 (Linux; Android 14; V2333) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.135 Mobile Safari/537.36',
    secChUa: CHROME_131_BRANDS, secChUaMobile: '?1', secChUaPlatform: '"Android"', secChUaPlatformVersion: '"14.0.0"', secChUaModel: '"V2333"',
    webglVendor: 'ARM', webglRenderer: 'Mali-G52 MC2', deviceMemoryGb: 4, hardwareConcurrency: 4, dpr: 2.0, maxTouchPoints: 5, platform: 'Linux armv8l',
  },
  {
    id: 'mob_in_moto_g24', name: 'Motorola G24 Power', category: 'MOBILE', regionAffinity: 'IN',
    userAgent: 'Mozilla/5.0 (Linux; Android 14; moto g24 power) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.135 Mobile Safari/537.36',
    secChUa: CHROME_131_BRANDS, secChUaMobile: '?1', secChUaPlatform: '"Android"', secChUaPlatformVersion: '"14.0.0"', secChUaModel: '"moto g24 power"',
    webglVendor: 'ARM', webglRenderer: 'Mali-G52 MC2', deviceMemoryGb: 6, hardwareConcurrency: 8, dpr: 2.5, maxTouchPoints: 5, platform: 'Linux armv8l',
  },
  {
    id: 'mob_in_redmi_note_13_5g', name: 'Redmi Note 13 5G', category: 'MOBILE', regionAffinity: 'IN',
    userAgent: 'Mozilla/5.0 (Linux; Android 14; 2312DRAABG) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.135 Mobile Safari/537.36',
    secChUa: CHROME_131_BRANDS, secChUaMobile: '?1', secChUaPlatform: '"Android"', secChUaPlatformVersion: '"14.0.0"', secChUaModel: '"2312DRAABG"',
    webglVendor: 'ARM', webglRenderer: 'Mali-G57 MC2', deviceMemoryGb: 6, hardwareConcurrency: 8, dpr: 2.75, maxTouchPoints: 5, platform: 'Linux armv8l',
  },
  {
    id: 'mob_in_galaxy_a15_5g', name: 'Samsung Galaxy A15 5G', category: 'MOBILE', regionAffinity: 'IN',
    userAgent: 'Mozilla/5.0 (Linux; Android 14; SM-A156E) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.135 Mobile Safari/537.36',
    secChUa: CHROME_131_BRANDS, secChUaMobile: '?1', secChUaPlatform: '"Android"', secChUaPlatformVersion: '"14.0.0"', secChUaModel: '"SM-A156E"',
    webglVendor: 'ARM', webglRenderer: 'Mali-G57 MC2', deviceMemoryGb: 6, hardwareConcurrency: 8, dpr: 2.625, maxTouchPoints: 5, platform: 'Linux armv8l',
  },
  {
    id: 'mob_in_oneplus_nord_ce4', name: 'OnePlus Nord CE 4', category: 'MOBILE', regionAffinity: 'IN',
    userAgent: 'Mozilla/5.0 (Linux; Android 14; CPH2613) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.135 Mobile Safari/537.36',
    secChUa: CHROME_131_BRANDS, secChUaMobile: '?1', secChUaPlatform: '"Android"', secChUaPlatformVersion: '"14.0.0"', secChUaModel: '"CPH2613"',
    webglVendor: 'Qualcomm', webglRenderer: 'Adreno (TM) 720', deviceMemoryGb: 8, hardwareConcurrency: 8, dpr: 2.75, maxTouchPoints: 5, platform: 'Linux armv8l',
  },
  {
    id: 'mob_global_galaxy_s24_ultra', name: 'Samsung Galaxy S24 Ultra', category: 'MOBILE', regionAffinity: 'IN',
    userAgent: 'Mozilla/5.0 (Linux; Android 14; SM-S928B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.135 Mobile Safari/537.36',
    secChUa: CHROME_131_BRANDS, secChUaMobile: '?1', secChUaPlatform: '"Android"', secChUaPlatformVersion: '"14.0.0"', secChUaModel: '"SM-S928B"',
    webglVendor: 'Qualcomm', webglRenderer: 'Adreno (TM) 750', deviceMemoryGb: 8, hardwareConcurrency: 8, dpr: 3.0, maxTouchPoints: 5, platform: 'Linux armv8l',
  },
  {
    id: 'mob_in_oneplus_12', name: 'OnePlus 12', category: 'MOBILE', regionAffinity: 'IN',
    userAgent: 'Mozilla/5.0 (Linux; Android 14; CPH2573) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.135 Mobile Safari/537.36',
    secChUa: CHROME_131_BRANDS, secChUaMobile: '?1', secChUaPlatform: '"Android"', secChUaPlatformVersion: '"14.0.0"', secChUaModel: '"CPH2573"',
    webglVendor: 'Qualcomm', webglRenderer: 'Adreno (TM) 750', deviceMemoryGb: 8, hardwareConcurrency: 8, dpr: 3.0, maxTouchPoints: 5, platform: 'Linux armv8l',
  },
  // --- REGIONAL / GLOBAL MOBILE (12) ---
  {
    id: 'mob_us_pixel_8a', name: 'Google Pixel 8a', category: 'MOBILE', regionAffinity: 'US',
    userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8a) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.135 Mobile Safari/537.36',
    secChUa: CHROME_131_BRANDS, secChUaMobile: '?1', secChUaPlatform: '"Android"', secChUaPlatformVersion: '"14.0.0"', secChUaModel: '"Pixel 8a"',
    webglVendor: 'ARM', webglRenderer: 'Mali-G715', deviceMemoryGb: 8, hardwareConcurrency: 8, dpr: 2.625, maxTouchPoints: 5, platform: 'Linux armv8l',
  },
  {
    id: 'mob_us_galaxy_s24', name: 'Samsung Galaxy S24', category: 'MOBILE', regionAffinity: 'US',
    userAgent: 'Mozilla/5.0 (Linux; Android 14; SM-S921U) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.135 Mobile Safari/537.36',
    secChUa: CHROME_131_BRANDS, secChUaMobile: '?1', secChUaPlatform: '"Android"', secChUaPlatformVersion: '"14.0.0"', secChUaModel: '"SM-S921U"',
    webglVendor: 'Qualcomm', webglRenderer: 'Adreno (TM) 750', deviceMemoryGb: 8, hardwareConcurrency: 8, dpr: 3.0, maxTouchPoints: 5, platform: 'Linux armv8l',
  },
  {
    id: 'mob_us_moto_stylus_5g', name: 'Moto G Stylus 5G', category: 'MOBILE', regionAffinity: 'US',
    userAgent: 'Mozilla/5.0 (Linux; Android 14; XT2419-2) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.135 Mobile Safari/537.36',
    secChUa: CHROME_131_BRANDS, secChUaMobile: '?1', secChUaPlatform: '"Android"', secChUaPlatformVersion: '"14.0.0"', secChUaModel: '"XT2419-2"',
    webglVendor: 'Qualcomm', webglRenderer: 'Adreno (TM) 710', deviceMemoryGb: 8, hardwareConcurrency: 8, dpr: 2.5, maxTouchPoints: 5, platform: 'Linux armv8l',
  },
  {
    id: 'mob_gb_pixel_9', name: 'Google Pixel 9', category: 'MOBILE', regionAffinity: 'GB',
    userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.135 Mobile Safari/537.36',
    secChUa: CHROME_131_BRANDS, secChUaMobile: '?1', secChUaPlatform: '"Android"', secChUaPlatformVersion: '"14.0.0"', secChUaModel: '"Pixel 9"',
    webglVendor: 'ARM', webglRenderer: 'Mali-G715', deviceMemoryGb: 8, hardwareConcurrency: 8, dpr: 2.625, maxTouchPoints: 5, platform: 'Linux armv8l',
  },
  {
    id: 'mob_gb_galaxy_a54', name: 'Samsung Galaxy A54 5G UK', category: 'MOBILE', regionAffinity: 'GB',
    userAgent: 'Mozilla/5.0 (Linux; Android 14; SM-A546B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.135 Mobile Safari/537.36',
    secChUa: CHROME_131_BRANDS, secChUaMobile: '?1', secChUaPlatform: '"Android"', secChUaPlatformVersion: '"14.0.0"', secChUaModel: '"SM-A546B"',
    webglVendor: 'ARM', webglRenderer: 'Mali-G68 MP5', deviceMemoryGb: 8, hardwareConcurrency: 8, dpr: 2.625, maxTouchPoints: 5, platform: 'Linux armv8l',
  },
  {
    id: 'mob_de_galaxy_a35', name: 'Samsung Galaxy A35 5G DE', category: 'MOBILE', regionAffinity: 'DE',
    userAgent: 'Mozilla/5.0 (Linux; Android 14; SM-A356B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.135 Mobile Safari/537.36',
    secChUa: CHROME_131_BRANDS, secChUaMobile: '?1', secChUaPlatform: '"Android"', secChUaPlatformVersion: '"14.0.0"', secChUaModel: '"SM-A356B"',
    webglVendor: 'ARM', webglRenderer: 'Mali-G68 MP5', deviceMemoryGb: 6, hardwareConcurrency: 8, dpr: 2.625, maxTouchPoints: 5, platform: 'Linux armv8l',
  },
  {
    id: 'mob_de_xiaomi_14', name: 'Xiaomi 14 EU', category: 'MOBILE', regionAffinity: 'DE',
    userAgent: 'Mozilla/5.0 (Linux; Android 14; 23127PN0CG) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.135 Mobile Safari/537.36',
    secChUa: CHROME_131_BRANDS, secChUaMobile: '?1', secChUaPlatform: '"Android"', secChUaPlatformVersion: '"14.0.0"', secChUaModel: '"23127PN0CG"',
    webglVendor: 'Qualcomm', webglRenderer: 'Adreno (TM) 750', deviceMemoryGb: 8, hardwareConcurrency: 8, dpr: 3.0, maxTouchPoints: 5, platform: 'Linux armv8l',
  },
  {
    id: 'mob_ca_pixel_7a', name: 'Google Pixel 7a CA', category: 'MOBILE', regionAffinity: 'CA',
    userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 7a) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.135 Mobile Safari/537.36',
    secChUa: CHROME_131_BRANDS, secChUaMobile: '?1', secChUaPlatform: '"Android"', secChUaPlatformVersion: '"14.0.0"', secChUaModel: '"Pixel 7a"',
    webglVendor: 'ARM', webglRenderer: 'Mali-G710', deviceMemoryGb: 8, hardwareConcurrency: 8, dpr: 2.625, maxTouchPoints: 5, platform: 'Linux armv8l',
  },
  {
    id: 'mob_au_galaxy_s23_fe', name: 'Samsung Galaxy S23 FE AU', category: 'MOBILE', regionAffinity: 'AU',
    userAgent: 'Mozilla/5.0 (Linux; Android 14; SM-S711B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.135 Mobile Safari/537.36',
    secChUa: CHROME_131_BRANDS, secChUaMobile: '?1', secChUaPlatform: '"Android"', secChUaPlatformVersion: '"14.0.0"', secChUaModel: '"SM-S711B"',
    webglVendor: 'ARM', webglRenderer: 'Xclipse 920', deviceMemoryGb: 8, hardwareConcurrency: 8, dpr: 2.625, maxTouchPoints: 5, platform: 'Linux armv8l',
  },
  {
    id: 'mob_kr_galaxy_s24_kr', name: 'Samsung Galaxy S24 KR', category: 'MOBILE', regionAffinity: 'KR',
    userAgent: 'Mozilla/5.0 (Linux; Android 14; SM-S921N) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.135 Mobile Safari/537.36',
    secChUa: CHROME_131_BRANDS, secChUaMobile: '?1', secChUaPlatform: '"Android"', secChUaPlatformVersion: '"14.0.0"', secChUaModel: '"SM-S921N"',
    webglVendor: 'ARM', webglRenderer: 'Xclipse 940', deviceMemoryGb: 8, hardwareConcurrency: 10, dpr: 3.0, maxTouchPoints: 5, platform: 'Linux armv8l',
  },
  {
    id: 'mob_sg_oneplus_12r', name: 'OnePlus 12R Global', category: 'MOBILE', regionAffinity: 'GLOBAL',
    userAgent: 'Mozilla/5.0 (Linux; Android 14; CPH2609) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.135 Mobile Safari/537.36',
    secChUa: CHROME_131_BRANDS, secChUaMobile: '?1', secChUaPlatform: '"Android"', secChUaPlatformVersion: '"14.0.0"', secChUaModel: '"CPH2609"',
    webglVendor: 'Qualcomm', webglRenderer: 'Adreno (TM) 740', deviceMemoryGb: 8, hardwareConcurrency: 8, dpr: 3.0, maxTouchPoints: 5, platform: 'Linux armv8l',
  },
  {
    id: 'mob_global_nothing_2a', name: 'Nothing Phone (2a)', category: 'MOBILE', regionAffinity: 'GLOBAL',
    userAgent: 'Mozilla/5.0 (Linux; Android 14; A142) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.135 Mobile Safari/537.36',
    secChUa: CHROME_131_BRANDS, secChUaMobile: '?1', secChUaPlatform: '"Android"', secChUaPlatformVersion: '"14.0.0"', secChUaModel: '"A142"',
    webglVendor: 'ARM', webglRenderer: 'Mali-G610 MC4', deviceMemoryGb: 8, hardwareConcurrency: 8, dpr: 2.5, maxTouchPoints: 5, platform: 'Linux armv8l',
  },
  // --- TABLET (3) ---
  {
    id: 'tab_in_xiaomi_pad_6', name: 'Xiaomi Pad 6', category: 'TABLET', regionAffinity: 'IN',
    userAgent: 'Mozilla/5.0 (Linux; Android 14; 23043RP34I) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.135 Safari/537.36',
    secChUa: CHROME_131_BRANDS, secChUaMobile: '?0', secChUaPlatform: '"Android"', secChUaPlatformVersion: '"14.0.0"', secChUaModel: '"23043RP34I"',
    webglVendor: 'Qualcomm', webglRenderer: 'Adreno (TM) 650', deviceMemoryGb: 6, hardwareConcurrency: 8, dpr: 2.0, maxTouchPoints: 5, platform: 'Linux armv8l',
  },
  {
    id: 'tab_global_galaxy_tab_s9', name: 'Samsung Galaxy Tab S9', category: 'TABLET', regionAffinity: 'GLOBAL',
    userAgent: 'Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.135 Safari/537.36',
    secChUa: CHROME_131_BRANDS, secChUaMobile: '?0', secChUaPlatform: '"Android"', secChUaPlatformVersion: '"14.0.0"', secChUaModel: '"SM-X710"',
    webglVendor: 'Qualcomm', webglRenderer: 'Adreno (TM) 740', deviceMemoryGb: 8, hardwareConcurrency: 8, dpr: 2.0, maxTouchPoints: 5, platform: 'Linux armv8l',
  },
  {
    id: 'tab_us_pixel_tablet', name: 'Google Pixel Tablet', category: 'TABLET', regionAffinity: 'US',
    userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel Tablet) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.135 Safari/537.36',
    secChUa: CHROME_131_BRANDS, secChUaMobile: '?0', secChUaPlatform: '"Android"', secChUaPlatformVersion: '"14.0.0"', secChUaModel: '"Pixel Tablet"',
    webglVendor: 'ARM', webglRenderer: 'Mali-G710', deviceMemoryGb: 8, hardwareConcurrency: 8, dpr: 2.0, maxTouchPoints: 5, platform: 'Linux armv8l',
  },
  // --- DESKTOP (9) ---
  {
    id: 'desk_in_win10_uhd630', name: 'Windows 10 Chrome (Intel UHD 630)', category: 'DESKTOP', regionAffinity: 'IN',
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.135 Safari/537.36',
    secChUa: CHROME_131_BRANDS, secChUaMobile: '?0', secChUaPlatform: '"Windows"', secChUaPlatformVersion: '"10.0.0"', secChUaModel: '""',
    webglVendor: 'Google Inc. (Intel)', webglRenderer: 'ANGLE (Intel, Intel(R) UHD Graphics 630 Direct3D11 vs_5_0 ps_5_0, D3D11)',
    deviceMemoryGb: 8, hardwareConcurrency: 8, dpr: 1.0, maxTouchPoints: 0, platform: 'Win32',
  },
  {
    id: 'desk_us_win11_rtx3060', name: 'Windows 11 Chrome (RTX 3060)', category: 'DESKTOP', regionAffinity: 'US',
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.135 Safari/537.36',
    secChUa: CHROME_131_BRANDS, secChUaMobile: '?0', secChUaPlatform: '"Windows"', secChUaPlatformVersion: '"15.0.0"', secChUaModel: '""',
    webglVendor: 'Google Inc. (NVIDIA)', webglRenderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)',
    deviceMemoryGb: 16, hardwareConcurrency: 12, dpr: 1.0, maxTouchPoints: 0, platform: 'Win32',
  },
  {
    id: 'desk_gb_win11_rtx4060', name: 'Windows 11 Chrome (RTX 4060)', category: 'DESKTOP', regionAffinity: 'GB',
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.135 Safari/537.36',
    secChUa: CHROME_131_BRANDS, secChUaMobile: '?0', secChUaPlatform: '"Windows"', secChUaPlatformVersion: '"15.0.0"', secChUaModel: '""',
    webglVendor: 'Google Inc. (NVIDIA)', webglRenderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 4060 Direct3D11 vs_5_0 ps_5_0, D3D11)',
    deviceMemoryGb: 16, hardwareConcurrency: 12, dpr: 1.25, maxTouchPoints: 0, platform: 'Win32',
  },
  {
    id: 'desk_de_win10_uhd770', name: 'Windows 10 Chrome (Intel UHD 770)', category: 'DESKTOP', regionAffinity: 'DE',
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.135 Safari/537.36',
    secChUa: CHROME_131_BRANDS, secChUaMobile: '?0', secChUaPlatform: '"Windows"', secChUaPlatformVersion: '"10.0.0"', secChUaModel: '""',
    webglVendor: 'Google Inc. (Intel)', webglRenderer: 'ANGLE (Intel, Intel(R) UHD Graphics 770 Direct3D11 vs_5_0 ps_5_0, D3D11)',
    deviceMemoryGb: 8, hardwareConcurrency: 8, dpr: 1.0, maxTouchPoints: 0, platform: 'Win32',
  },
  {
    id: 'desk_ca_win11_rtx3070', name: 'Windows 11 Chrome (RTX 3070)', category: 'DESKTOP', regionAffinity: 'CA',
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.135 Safari/537.36',
    secChUa: CHROME_131_BRANDS, secChUaMobile: '?0', secChUaPlatform: '"Windows"', secChUaPlatformVersion: '"15.0.0"', secChUaModel: '""',
    webglVendor: 'Google Inc. (NVIDIA)', webglRenderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3070 Direct3D11 vs_5_0 ps_5_0, D3D11)',
    deviceMemoryGb: 16, hardwareConcurrency: 12, dpr: 1.25, maxTouchPoints: 0, platform: 'Win32',
  },
  {
    id: 'desk_us_macos_air_m1', name: 'macOS Chrome (MacBook Air M1)', category: 'DESKTOP', regionAffinity: 'US',
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.135 Safari/537.36',
    secChUa: CHROME_131_BRANDS, secChUaMobile: '?0', secChUaPlatform: '"macOS"', secChUaPlatformVersion: '"14.0.0"', secChUaModel: '""',
    webglVendor: 'Google Inc. (Apple)', webglRenderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M1, Unspecified Version)',
    deviceMemoryGb: 8, hardwareConcurrency: 8, dpr: 2.0, maxTouchPoints: 0, platform: 'MacIntel',
  },
  {
    id: 'desk_gb_macos_air_m2', name: 'macOS Chrome (MacBook Air M2)', category: 'DESKTOP', regionAffinity: 'GB',
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.135 Safari/537.36',
    secChUa: CHROME_131_BRANDS, secChUaMobile: '?0', secChUaPlatform: '"macOS"', secChUaPlatformVersion: '"14.5.0"', secChUaModel: '""',
    webglVendor: 'Google Inc. (Apple)', webglRenderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)',
    deviceMemoryGb: 8, hardwareConcurrency: 8, dpr: 2.0, maxTouchPoints: 0, platform: 'MacIntel',
  },
  {
    id: 'desk_au_macos_pro_m3', name: 'macOS Chrome (MacBook Pro M3)', category: 'DESKTOP', regionAffinity: 'AU',
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.135 Safari/537.36',
    secChUa: CHROME_131_BRANDS, secChUaMobile: '?0', secChUaPlatform: '"macOS"', secChUaPlatformVersion: '"15.0.0"', secChUaModel: '""',
    webglVendor: 'Google Inc. (Apple)', webglRenderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M3, Unspecified Version)',
    deviceMemoryGb: 16, hardwareConcurrency: 10, dpr: 2.0, maxTouchPoints: 0, platform: 'MacIntel',
  },
  {
    id: 'desk_de_macos_pro_m3', name: 'macOS Chrome (MacBook Pro M3 DE)', category: 'DESKTOP', regionAffinity: 'DE',
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.135 Safari/537.36',
    secChUa: CHROME_131_BRANDS, secChUaMobile: '?0', secChUaPlatform: '"macOS"', secChUaPlatformVersion: '"14.0.0"', secChUaModel: '""',
    webglVendor: 'Google Inc. (Apple)', webglRenderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M3, Unspecified Version)',
    deviceMemoryGb: 16, hardwareConcurrency: 10, dpr: 2.0, maxTouchPoints: 0, platform: 'MacIntel',
  },
];

function step(id, label, optional = false, skippable = false) {
  return { id, label, optional, skippable };
}

const WORKFLOW_PRESETS = {
  ADS_WALA: {
    id: 'ADS_WALA',
    label: 'Ads wala',
    summary: 'Adaptive page-aware flow · Close overlays -> Open post -> Redirect recovery -> Length-scaled read -> Back & finish',
    steps: [
      step(1, 'Randomized Waits 8-18s'),
      step(2, 'Ad/overlay check & close', true, false),
      step(3, 'Dismiss banners', true, false),
      step(4, 'Randomized Waits 4-14s'),
      step(5, 'Scroll 18-32%', true, true),
      step(6, 'Randomized Waits 5-15s'),
      step(7, 'Open post (internal link)', true, false),
      step(8, 'Randomized Waits 4-10s'),
      step(9, 'Redirect recovery (back to post)', false, false),
      step(10, 'Ad/overlay check & close', true, false),
      step(11, 'Scroll 25-45%', true, true),
      step(12, 'Randomized Waits 6-14s'),
      step(13, 'Scroll 50-70%', true, true),
      step(14, 'Ad/overlay check & close', true, false),
      step(15, 'Randomized Waits 6-16s'),
      step(16, 'Scroll 75-95%', true, true),
      step(17, 'Randomized Waits 4-10s'),
      step(18, 'Video ad 8s wait then Skip/Close/Install', true, false),
      step(19, 'Ad link click (tracker first)', true, false),
      step(20, 'Randomized Waits 10-20s'),
      step(21, 'Landing activity: scroll 25-45%, wait 6-14s, scroll 50-70%, wait 8-16s', true, true),
      step(22, 'Landing internal link 40% (10-20s, back)', true, true),
      step(23, 'Redirect recovery (back to post)', false, false),
      step(24, 'Go back'),
      step(25, 'Scroll 85-100%', true, true),
      step(26, 'Randomized Waits 6-12s'),
    ],
  },
  DIRECT_LINK: {
    id: 'DIRECT_LINK',
    label: 'Direct Link',
    summary: 'Direct page (no ads) -> 70% internal link (same tab) -> Dwell & Back',
    steps: [
      step(1, 'Randomized Waits 10-20s'),
      step(2, 'Scroll 20-35%', true, true),
      step(3, 'Randomized Waits 5-15s'),
      step(4, 'Scroll 45-65%', true, true),
      step(5, 'Randomized Waits 8-20s'),
      step(6, 'Pause scroll 2-4s (30% chance)', true, false),
      step(7, 'Open internal link 70% (same tab)', true, false),
      step(8, 'Randomized Waits 15-30s'),
      step(9, 'Scroll 20-40%', true, true),
      step(10, 'Randomized Waits 5-12s'),
      step(11, 'Open landing internal link 50-70% (same tab)', true, false),
      step(12, 'Randomized Waits 10-20s'),
      step(13, 'Scroll 25-45%', true, true),
      step(14, 'Randomized Waits 5-12s'),
      step(15, 'Go back to landing'),
      step(16, 'Randomized Waits 6-12s'),
      step(17, 'Scroll 65-90%', true, true),
      step(18, 'Randomized Waits 6-18s'),
      step(19, 'Go back'),
      step(20, 'Randomized Waits 4-10s'),
    ],
  },
  NORMAL_WEBSITE: {
    id: 'NORMAL_WEBSITE',
    label: 'Normal Website',
    summary: 'Slow Read 90s (randomized) -> Smart Auto-Click internal -> Back if URL changed',
    steps: [
      step(1, 'Randomized Waits 8-18s'),
      step(2, 'Dismiss banners', true, false),
      step(3, 'Randomized Waits 4-14s'),
      step(4, 'Scroll 18-32%', true, true),
      step(5, 'Randomized Waits 5-15s'),
      step(6, 'Scroll 40-60%', true, true),
      step(7, 'Randomized Waits 6-18s'),
      step(8, 'Pause scroll 2-4s (30% chance)', true, false),
      step(9, 'Smart Auto-Click safe CTA/link', true, false),
      step(10, 'Randomized Waits 8-20s'),
      step(11, 'Scroll 60-85%', true, true),
      step(12, 'Randomized Waits 6-18s'),
      step(13, 'Go back'),
      step(14, 'Randomized Waits 4-10s'),
      step(15, 'Scroll 85-100%', true, true),
      step(16, 'Randomized Waits 6-12s'),
    ],
  },
  SLOW_READ_90: {
    id: 'SLOW_READ_90',
    label: 'Slow Read 90s (Back)',
    summary: 'Long first wait -> Slow scroll & read -> Smart Auto-Click -> Back if URL changed',
    steps: [
      step(1, 'Wait 12s'), step(2, 'Dismiss banners', true, false), step(3, 'Wait 8s'),
      step(4, 'Scroll 25%', false, true), step(5, 'Wait 8s'), step(6, 'Scroll 50%', false, true),
      step(7, 'Wait 10s'), step(8, 'Smart Auto-Click safe CTA/link', true, false), step(9, 'Wait 12s'),
      step(10, 'Scroll 40%', false, true), step(11, 'Wait 8s'), step(12, 'Go back'),
      step(13, 'Wait 6s'), step(14, 'Scroll 70%', false, true), step(15, 'Wait 8s'),
    ],
  },
  SLOW_READ_90_NO_BACK: {
    id: 'SLOW_READ_90_NO_BACK',
    label: 'Slow Read 90s (No Back)',
    summary: 'Long first wait -> Slow scroll & read -> Smart Auto-Click -> Keep reading',
    steps: [
      step(1, 'Wait 12s'), step(2, 'Dismiss banners', true, false), step(3, 'Wait 8s'),
      step(4, 'Scroll 25%', false, true), step(5, 'Wait 8s'), step(6, 'Scroll 50%', false, true),
      step(7, 'Wait 10s'), step(8, 'Smart Auto-Click safe CTA/link', true, false), step(9, 'Wait 12s'),
      step(10, 'Scroll 40%', false, true), step(11, 'Wait 8s'), step(12, 'Scroll 60%', false, true),
      step(13, 'Wait 6s'), step(14, 'Scroll 70%', false, true), step(15, 'Wait 8s'),
    ],
  },
  FULL_AUTO_AGENT: {
    id: 'FULL_AUTO_AGENT',
    label: 'Full Auto Agent',
    summary: 'Dismiss popups -> Scroll & Read -> Smart Auto-Click -> Extract',
    steps: [
      step(1, 'Dismiss banners', true, false),
      step(2, 'Scroll 35%', false, true),
      step(3, 'Wait 3s'),
      step(4, 'Smart Auto-Click safe CTA/link', true, false),
      step(5, 'Scroll 70%', false, true),
      step(6, 'Wait 4s'),
      step(7, 'Extract h1, h2, main, p', true, true),
    ],
  },
  AUTO_CLICK_FLOW: {
    id: 'AUTO_CLICK_FLOW',
    label: 'Auto-Click Flow',
    summary: 'Dismiss overlays -> Read page -> Smart Auto-Click -> Human dwell',
    steps: [
      step(1, 'Dismiss banners', true, false),
      step(2, 'Scroll 35%', false, true),
      step(3, 'Wait 4s'),
      step(4, 'Smart Auto-Click safe CTA/link', true, false),
      step(5, 'Scroll 65%', false, true),
      step(6, 'Wait 5s'),
    ],
  },
  DEEP_READ_FLOW: {
    id: 'DEEP_READ_FLOW',
    label: 'Deep Read Flow',
    summary: 'Dismiss popups -> Walk page -> Expand/Next -> Dwell',
    steps: [
      step(1, 'Dismiss banners', true, false),
      step(2, 'Scroll 45%', false, true),
      step(3, 'Wait 4s'),
      step(4, 'Smart Auto-Click safe CTA/link', true, false),
      step(5, 'Scroll bottom', false, true),
      step(6, 'Wait 3s'),
    ],
  },
  SEARCH_EXPLORE: {
    id: 'SEARCH_EXPLORE',
    label: 'Search & Explore',
    summary: 'Auto-fill search bar -> Submit -> Scroll & Auto-Click',
    steps: [
      step(1, 'Dismiss banners', true, false),
      step(2, 'Wait input[type=search], input[name=q]'),
      step(3, "Type 'latest updates' -> input[type=search]"),
      step(4, 'Enter input[type=search]'),
      step(5, 'Wait 4s'),
      step(6, 'Scroll 50%', false, true),
      step(7, 'Smart Auto-Click safe CTA/link', true, false),
    ],
  },
  MONITOR_EXTRACT: {
    id: 'MONITOR_EXTRACT',
    label: 'Monitor & Extract',
    summary: 'Extract headings & body summary -> Scroll -> Wait',
    steps: [
      step(1, 'Wait h1, main, p, body'),
      step(2, 'Extract h1, h2, p'),
      step(3, 'Scroll 40%', false, true),
      step(4, 'Wait 6s'),
    ],
  },
};

function pickPresetForTab(category, regionCountryCode = 'US', seed = 1, excludeIds = new Set()) {
  const cat = String(category || 'MOBILE').toUpperCase();
  const upper = String(regionCountryCode || '').trim().toUpperCase();
  const catPool = DEVICE_PRESETS.filter((p) => p.category === cat);
  const pool0 = catPool.length ? catPool : DEVICE_PRESETS;
  const regMatches = upper ? pool0.filter((p) => p.regionAffinity === upper) : [];
  const basePool = regMatches.length
    ? regMatches
    : (pool0.filter((p) => p.regionAffinity === 'GLOBAL').length ? pool0.filter((p) => p.regionAffinity === 'GLOBAL') : pool0);
  const filtered = excludeIds.size
    ? (basePool.filter((p) => !excludeIds.has(p.id)).length
        ? basePool.filter((p) => !excludeIds.has(p.id))
        : (pool0.filter((p) => !excludeIds.has(p.id)).length ? pool0.filter((p) => !excludeIds.has(p.id)) : basePool))
    : basePool;
  const idx = Math.abs(Number(seed) || 0) % filtered.length;
  return filtered[idx];
}

function resolveScreenGeometry(preset, seed = 1) {
  const cat = preset && preset.category ? preset.category : 'MOBILE';
  if (cat === 'DESKTOP') {
    const [w, h] = DESKTOP_SCREENS[Math.abs(Number(seed) || 0) % DESKTOP_SCREENS.length];
    return { screenWidth: w, screenHeight: h, viewportWidth: w, viewportHeight: Math.max(540, h - 108), isMobile: false };
  }
  if (cat === 'TABLET') {
    return { screenWidth: 800, screenHeight: 1280, viewportWidth: 800, viewportHeight: 1184, isMobile: true };
  }
  const [w, h] = MOBILE_ANDROID_SCREENS[Math.abs(Number(seed) || 0) % MOBILE_ANDROID_SCREENS.length];
  const bar = Math.max(72, Math.min(118, Math.round(h * 0.12)));
  return { screenWidth: w, screenHeight: h, viewportWidth: w, viewportHeight: Math.max(480, h - bar), isMobile: true };
}

function isPrivateOrLocalIp(rawIp) {
  const ip = String(rawIp || '').trim().replace(/^\[|\]$/g, '').split('%')[0].toLowerCase();
  if (!ip) return true;
  if (ip === 'localhost' || ip.endsWith('.local')) return true;

  const v4 = ip.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const a = Number(v4[1]);
    const b = Number(v4[2]);
    const c = Number(v4[3]);
    const d = Number(v4[4]);
    if ([a, b, c, d].some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 0 && c === 0) return true;
    if (a === 192 && b === 168) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a >= 224) return true;
    return false;
  }

  if (ip.includes(':')) {
    if (ip === '::' || ip === '::1') return true;
    if (ip.startsWith('::ffff:')) {
      return isPrivateOrLocalIp(ip.slice(7));
    }
    const firstHextet = ip.split(':')[0] || '';
    if (firstHextet.startsWith('fc') || firstHextet.startsWith('fd')) return true;
    if (/^fe[89ab][0-9a-f]?$/i.test(firstHextet)) return true;
    if (firstHextet.startsWith('ff')) return true;
  }
  return false;
}

function alignPresetToEngineVersion(preset, engineVersion = '') {
  const base = preset || {};
  const rawVer = String(engineVersion || '').trim();
  const fullMatch = rawVer.match(/(\d+)\.(\d+)\.(\d+)\.(\d+)/);
  const majorMatch = fullMatch || rawVer.match(/(\d+)/);
  const major = majorMatch ? majorMatch[1] : '131';
  const fullVersion = fullMatch ? fullMatch[0] : (majorMatch ? `${major}.0.0.0` : DEFAULT_UA_FULL_VERSION);

  const origUa = String(base.userAgent || '');
  const updatedUa = /Chrome\/\d+/i.test(origUa)
    ? origUa.replace(/Chrome\/\d+(?:\.\d+)*/i, `Chrome/${major}.0.0.0`)
    : origUa;
  const origBrands = String(base.secChUa || CHROME_131_BRANDS);
  const updatedBrands = origBrands
    .replace(/"Google Chrome";v="\d+"/g, `"Google Chrome";v="${major}"`)
    .replace(/"Chromium";v="\d+"/g, `"Chromium";v="${major}"`);

  return {
    ...base,
    userAgent: updatedUa,
    secChUa: updatedBrands,
    effectiveChromeMajor: major,
    uaFullVersion: fullVersion,
  };
}

module.exports = {
  CHROME_131_BRANDS,
  DEFAULT_UA_FULL_VERSION,
  REGION_CATALOG,
  MOBILE_ANDROID_SCREENS,
  DESKTOP_SCREENS,
  DEVICE_PRESETS,
  WORKFLOW_PRESETS,
  clampNavigatorDeviceMemoryGb,
  isPrivateOrLocalIp,
  alignPresetToEngineVersion,
  pickPresetForTab,
  resolveScreenGeometry,
};
