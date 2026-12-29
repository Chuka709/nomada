-- M08 «Загвар бүрийн стандарт тохиргооны профайл»: төхөөрөмжийг манай сервер рүү чиглүүлэх SMS командууд.
--
-- Энд зөвхөн загвар: {host}, {ip}, {backup_host}, {port}-ийг API орчны тохиргооноос (DEVICE_SERVER_HOST г.м.) нөхнө,
-- {apn}-ийг суурилуулагч бичнэ. Домэйн солигдоход migration хэрэггүй.
-- Командыг нийтийн баримтаас авав (`sources`); бодит төхөөрөмж дээр шалгатал `confirmed` = false.
-- Баримтаар баталж чадаагүй загварт (Meitrack, Ruptela, Fifotrack, Wialon IPS) профайл бичихгүй: зөвхөн хаяг, порт.
-- Илгээх завсар ≤ 300 с: gateway 10 минут чимээгүй холболтыг хаадаг (GatewayServer.DEFAULT_IDLE).

-- migrate:up
UPDATE app.device_models SET config_profile = '{
  "steps": [
    {"key": "apn", "command": "  setparam 2001:{apn}"},
    {"key": "server", "command": "  setparam 2004:{host};2005:{port};2006:0"},
    {"key": "backup", "command": "  setparam 2007:{backup_host};2008:{port};2009:0;2010:1"}
  ],
  "leading_spaces": 2,
  "settings": [
    {"name": "Network Ping Timeout", "value": "300"},
    {"name": "Sort by", "value": "Newest"},
    {"name": "ACK Type", "value": "AVL"}
  ],
  "confirmed": false,
  "sources": ["https://wiki.teltonika-gps.com/view/FMB_setparam", "https://wiki.teltonika-gps.com/view/FMB920_Parameter_list", "https://gps-trace.com/en/devices/teltonika-fmb920"]
}' WHERE id IN ('teltonika-fmb920', 'teltonika-fmb120', 'teltonika-fmb640', 'teltonika-fmc130');

UPDATE app.device_models SET config_profile = '{
  "steps": [
    {"key": "apn", "command": "APN,{apn}#"},
    {"key": "server", "command": "SERVER,1,{host},{port},0#"},
    {"key": "gprs", "command": "GPRSON,1#"},
    {"key": "timezone", "command": "GMT,E,0#"},
    {"key": "interval", "command": "TIMER,30,300#"},
    {"key": "check", "command": "PARAM#"}
  ],
  "confirmed": false,
  "sources": ["https://gps-trace.com/en/devices/concox-gt06n", "https://www.plaspy.com/Devices/Trackers/concox/gt06n"]
}' WHERE id = 'concox-gt06n';

UPDATE app.device_models SET config_profile = '{
  "steps": [
    {"key": "apn", "command": "8030000 {apn}"},
    {"key": "server", "command": "8040000 {ip} {port}"},
    {"key": "timezone", "command": "8960000 00"},
    {"key": "interval_on", "command": "8050000 30"},
    {"key": "interval_off", "command": "8090000 300"},
    {"key": "check", "command": "RCONF"}
  ],
  "factory_password": "0000",
  "confirmed": false,
  "sources": ["https://gps-trace.com/devices/sinotrack-st-901", "https://manuals.plus/m/93874ec4b0a135402b947f74e8c2c50f711e2face4b59e2716f3ff3a6ffc704e"]
}' WHERE id = 'sinotrack-st901';

UPDATE app.device_models SET config_profile = '{
  "steps": [
    {"key": "apn", "command": "apn123456 {apn}"},
    {"key": "server", "command": "adminip123456 {ip} {port}"},
    {"key": "gprs", "command": "gprs123456"},
    {"key": "timezone", "command": "time zone123456 0"},
    {"key": "interval", "command": "fix060s060s***n123456"},
    {"key": "check", "command": "check123456"}
  ],
  "factory_password": "123456",
  "confirmed": false,
  "sources": ["https://www.plaspy.com/Devices/Trackers/coban/tk103b"]
}' WHERE id = 'coban-tk103b';

-- migrate:down
UPDATE app.device_models SET config_profile = '{}'
 WHERE id IN ('teltonika-fmb920', 'teltonika-fmb120', 'teltonika-fmb640', 'teltonika-fmc130',
              'concox-gt06n', 'sinotrack-st901', 'coban-tk103b');
