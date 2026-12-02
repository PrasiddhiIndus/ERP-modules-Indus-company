# HR Site › Payroll (demo)

Frontend-only payroll desk. It does not call the API and does not write to the database. Figures stay in this browser session.

Open it from HR Site › Payroll. The sidebar is the existing ERP sidebar.

| Page | What it does |
| --- | --- |
| Dashboard | Site status, net pay, and what is still left for the selected month |
| Process payroll | Five steps: site, attendance, salary sheet, allowances, review and lock |
| Loans and advances | Principal and months. The monthly amount is principal ÷ months, rounded up |
| Held salary and history | Holds, and a month-wise record of what was paid |
| Employees | Site list, CTC, bank (masked), loans, and transfer |
| Reports | Salary, statutory, overtime, loans, held. Export is a spreadsheet file |
| Registers and files | CLRA and labour-code rows, plus PF, ESIC, and the bank file preview |
| Site set-up | Division, pay cycle, pay day, and which forms the site produces |
| Formula master | Standard components and a per-site layout |
| Statutory master | Central PF/ESI, state PT and LWF, and a site override |

A locked site keeps the salary snapshot from the moment it was locked. Formula, rate, CTC, and transfer changes apply only while the run is still unlocked.

PF ECR and ESIC files in this demo use the columns already on the salary sheet. Confirm the current EPFO and ESIC upload layout before using them for a filing.
