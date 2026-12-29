#!/bin/zsh
# ดับเบิลคลิกไฟล์นี้บน Mac เพื่อเปิดเซิร์ฟเวอร์ แล้วเปิดลิงก์ที่แสดงบน iPad (Wi-Fi เดียวกัน)
# ต้องใช้ลิงก์ชื่อเครื่อง (.local) ไม่ใช่เลข IP เพราะ YouTube บล็อกเพลงส่วนใหญ่เมื่อเปิดผ่านเลข IP
cd "$(dirname "$0")"
NAME=$(scutil --get LocalHostName)
echo ""
echo "  เปิดบน iPad (Safari):  http://$NAME.local:8080"
echo "  ปิดเซิร์ฟเวอร์: กด Ctrl+C หรือปิดหน้าต่างนี้"
echo ""
exec python3 -m http.server 8080 --bind 0.0.0.0
