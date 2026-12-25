"""Run with: python -m unittest (from this folder)."""
import unittest
from unittest.mock import patch

import fitz

import redliner


class ApplyRedlinesTest(unittest.TestCase):
    def apply(self, **proposal):
        doc = fitz.open()
        page = doc.new_page()
        page.insert_text((72, 100), "Due in 30 days")
        page.insert_text((72, 200), "Keep this line")
        box = page.search_for("Due in 30 days")[0]
        proposal.update(page_number=1, x=box.x0, y=box.y0, width=box.width, height=box.height)
        with patch.object(redliner, "download_pdf_from_s3", return_value=doc.tobytes()):
            result = redliner.apply_redlines("key", [proposal])
        return fitz.open(stream=result, filetype="pdf")[0].get_text()

    def test_replacement_removes_old_text_and_adds_new(self):
        text = self.apply(proposal_type="replacement", proposed_text="Due in 60 days")
        self.assertNotIn("30", text)
        self.assertIn("60", text)
        self.assertIn("Keep this line", text)

    def test_deletion_removes_only_the_selected_text(self):
        text = self.apply(proposal_type="deletion", proposed_text=None)
        self.assertNotIn("Due in", text)
        self.assertIn("Keep this line", text)


if __name__ == "__main__":
    unittest.main()
