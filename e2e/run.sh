#!/bin/sh
# اختبارات واجهة شاملة (متصفح محاكى jsdom) — تتطلب: npm install --save-dev jsdom
set -e
for f in smoke keep smoke2 smoke3 smoke4 smoke5 smoke6 smoke7 smoke8 smoke9 smoke10 smoke11 app-shell app-login app-register app-security app-frame app-prices app-wages app-price-source app-store-settings app-account app-users app-inventory app-item app-add app-stamp app-sale app-sale-customer app-exchange app-invoices app-sell-item app-home app-treasury app-labels-settings app-labels-print app-labels-scan app-amanat app-workshop app-suppliers app-reports app-compliance app-analytics app-admin app-admin-subs app-admin-pay app-admin-catalog app-admin-admins app-admin-links app-customers app-messages app-branches app-review; do node --disable-warning=ExperimentalWarning e2e/$f.js; done
