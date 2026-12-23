"""Create tiny local documents for the ingest self test.

Usage: python make-fixtures.py <directory> <plugin-directory>
Only the standard DSH Python libraries (python-docx, python-pptx, openpyxl)
and the plugin-local PyMuPDF are needed. All files are synthetic.
"""
import os
import sys
from pathlib import Path

out = Path(sys.argv[1])
plugin = Path(sys.argv[2])
sys.path.insert(0, str(plugin / ".pydeps"))

for name in ("notes", "docs", "slides", "sheets", "papers", "zdup", "ignore"):
    (out / name).mkdir(parents=True, exist_ok=True)

contact = (
    "Airbag calibration note\n\n"
    "Airbag calibration uses *CONTACT_AUTOMATIC_SURFACE_TO_SURFACE. "
    "Occupant restraint tuning is verified with the airbagz signal.\n\n"
    "气囊标定测试：检查接触参数与展开时序。\n"
)
(out / "notes" / "contact.txt").write_text(contact, encoding="utf-8")
(out / "notes" / "guide.md").write_text(
    "# 操作指南\n\n这是一份 Markdown 输入样例，记录 LS-DYNA 接触卡片与气囊标定的操作步骤。\n",
    encoding="utf-8",
)
(out / "zdup" / "copy.txt").write_text(contact, encoding="utf-8")
(out / "ignore" / "readme.xyz").write_text("unsupported fixture", encoding="utf-8")
(out / "ignore" / ".hidden.md").write_text("hidden fixture", encoding="utf-8")
(out / "ignore" / "~$temp.docx").write_text("office lock fixture", encoding="utf-8")

(out / "notes" / "table.csv").write_text(
    "part,mass_g,note\nliner,12.5,copper shaped charge liner\ncasing,80,steel cylinder\n",
    encoding="utf-8-sig",
)
(out / "notes" / "page.html").write_text(
    "<html><head><title>Range Safety</title><style>.x{color:red}</style>"
    "<script>var hidden_script_token='DO_NOT_INDEX';</script></head><body>"
    "<h1>Range Safety</h1><p>Keep a water-saturated sandy gravel backstop behind the target. "
    "Visible range-word: downrange marker.</p></body></html>",
    encoding="utf-8",
)

from docx import Document

doc = Document()
doc.core_properties.title = "Blast Test Report"
doc.add_heading("Blast Test Report", level=1)
doc.add_paragraph("The overpressure sensor fired at 12 ms. 中文段落：冲击波测试报告。")
table = doc.add_table(rows=2, cols=2)
table.cell(0, 0).text = "Gauge"
table.cell(0, 1).text = "Pressure"
table.cell(1, 0).text = "P1"
table.cell(1, 1).text = "42 kPa"
doc.save(str(out / "docs" / "report.docx"))

from pptx import Presentation
from pptx.util import Inches

prs = Presentation()
prs.core_properties.title = "Deployment Overview"
slide = prs.slides.add_slide(prs.slide_layouts[1])
slide.shapes.title.text = "Deployment Overview"
slide.placeholders[1].text = "Loitering payload survey\nWing deployment mechanism"
slide.notes_slide.notes_text_frame.text = "Speaker note: verify folded-wing release."
slide2 = prs.slides.add_slide(prs.slide_layouts[5])
slide2.shapes.title.text = "Mass budget"
tbl = slide2.shapes.add_table(2, 2, Inches(1), Inches(2), Inches(4), Inches(1)).table
tbl.cell(0, 0).text = "Subsystem"
tbl.cell(0, 1).text = "Mass"
tbl.cell(1, 0).text = "Payload"
tbl.cell(1, 1).text = "3 kg"
prs.save(str(out / "slides" / "deck.pptx"))

from openpyxl import Workbook

wb = Workbook()
ws = wb.active
ws.title = "Contact Settings"
ws.append(["Parameter", "Value"])
ws.append(["friction", 0.2])
ws.append(["soft constraint", "SOFT=1"])
wb.save(str(out / "sheets" / "data.xlsx"))

import fitz

pdf = fitz.open()
page = pdf.new_page()
page.insert_text((72, 72), "Airbag Calibration PDF", fontsize=18)
page.insert_text((72, 110), "Local PDF extraction fixture. Signal: airbagz semantic marker zephyr.", fontsize=11)
page2 = pdf.new_page()
page2.insert_text((72, 72), "Second page: contact friction coefficient is 0.2 and the sensor fires at 12 ms.", fontsize=11)
pdf.set_metadata({"title": "Airbag Calibration PDF", "author": "Synthetic Tester"})
pdf.save(str(out / "papers" / "airbag.pdf"))
pdf.close()

blank = fitz.open()
blank.new_page()
blank.save(str(out / "papers" / "scan.pdf"))
blank.close()
print("fixtures created at", out)
