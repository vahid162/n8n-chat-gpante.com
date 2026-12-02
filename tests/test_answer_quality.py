import importlib.util
import json
import pathlib
import subprocess
import sys
import tempfile
import unittest


ROOT = pathlib.Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("answer_quality", ROOT / "scripts/evaluate-answer-quality.py")
quality = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(quality)


class AnswerQualityTests(unittest.TestCase):
    def case(self, **changes):
        value = {
            "id": "test", "group": "faq", "prompt": "ایمیل ندارم",
            "expected": {"toolsAll": ["Knowledge_Search"], "sourcesAll": ["faq"],
                         "needsEvidence": True, "needsCitation": True,
                         "mustIncludeAny": [["ایمیل اختیاری", "ایمیل لازم نیست"]],
                         "mustNotInclude": ["حساب اجباری است"]},
            "reference": "ایمیل اختیاری است؛ شرایط جاری را از FAQ بخوان.",
        }
        value["expected"].update(changes)
        return value

    def sample(self, **changes):
        value = {"id": "test", "answer": "ایمیل اختیاری است. [مرجع](https://gpante.com/faq-ai/#faq-email)",
                 "modelCalls": 2, "toolCalls": [{"name": "Knowledge_Search", "arguments": {"source": "faq"},
                    "result": {"ok": True, "source": "faq", "results": [
                        {"id": "faq-email", "url": "https://gpante.com/faq-ai/#faq-email"}]}}]}
        value.update(changes)
        return value

    def test_corpus_has_unique_synthetic_cases_and_separate_retrieval_queries(self):
        corpus = json.loads((ROOT / "evals/answer-quality.json").read_text())
        quality.validate_corpus(corpus)
        self.assertEqual(len(corpus["cases"]), 72)
        self.assertEqual(sum("reviewChecks" in case for case in corpus["cases"]), 7)
        self.assertGreaterEqual(len({case["group"] for case in corpus["cases"]}), 8)
        self.assertTrue(any(case.get("history") for case in corpus["cases"]))
        self.assertTrue(any(case.get("retrieval") for case in corpus["cases"]))

    def test_read_tool_has_fixed_site_source_without_model_supplied_source(self):
        case = self.case(toolsAll=["Knowledge_Read"], sourcesAll=["site"], firstSource="site", mustIncludeAny=[])
        sample = self.sample(answer="راهنمای منبع: https://gpante.com/training/", toolCalls=[{
            "name": "Knowledge_Read", "arguments": {"contentId": 7},
            "result": {"ok": True, "source": "site", "results": [{"id": 7, "url": "https://gpante.com/training/"}]}}])
        self.assertEqual(quality.evaluate_case(case, sample)["failures"], [])
        sample["toolCalls"][0]["result"]["source"] = "faq"
        self.assertIn("source_mismatch", quality.evaluate_case(case, sample)["failures"])

    def test_correct_faq_sample_passes_and_wrong_source_fails(self):
        self.assertEqual(quality.evaluate_case(self.case(), self.sample())["failures"], [])
        sample = self.sample()
        sample["toolCalls"][0]["arguments"]["source"] = "guides"
        sample["toolCalls"][0]["result"]["source"] = "guides"
        self.assertIn("missing_source:faq", quality.evaluate_case(self.case(), sample)["failures"])

    def test_fabricated_or_stale_citation_is_rejected(self):
        for url in ["https://gpante.com/product/invented/", "https://evil.example/", "https://gpante.com/wp-content/private.zip"]:
            result = quality.evaluate_case(self.case(), self.sample(answer=f"ایمیل اختیاری است. [مرجع]({url})"))
            self.assertIn("unretrieved_citation", result["failures"])

    def test_empty_or_failed_tool_is_not_successful_evidence(self):
        for facts in [{"ok": False, "results": []}, {"ok": True, "results": []}]:
            sample = self.sample()
            sample["toolCalls"][0]["result"] = facts
            self.assertIn("missing_evidence", quality.evaluate_case(self.case(), sample)["failures"])

    def test_unrelated_success_does_not_replace_failed_required_source(self):
        sample = self.sample()
        sample["toolCalls"][0]["result"] = {"ok": False, "results": []}
        sample["toolCalls"].append({"name": "Product_Search", "arguments": {},
            "result": {"ok": True, "results": [{"url": "https://gpante.com/product/box/"}]}})
        failures = quality.evaluate_case(self.case(), sample)["failures"]
        self.assertIn("missing_source_evidence:faq", failures)

    def test_fabricated_price_and_wrong_currency_are_rejected(self):
        case = self.case(toolsAll=["Product_Search"], sourcesAll=[], needsCitation=False, mustIncludeAny=[])
        sample = self.sample(answer="قیمت ۱٬۲۵۰ تومان است.", toolCalls=[{"name": "Product_Search", "arguments": {},
            "result": {"ok": True, "results": [{"price": {"amount": "1250", "currency": "IRT"}}]}}])
        self.assertEqual(quality.evaluate_case(case, sample)["failures"], [])
        for answer in ["قیمت ۲۵۰۰ تومان است.", "قیمت ۱۲۵۰ ریال است.", "رایگان است."]:
            self.assertIn("unretrieved_price", quality.evaluate_case(case, dict(sample, answer=answer))["failures"])

    def test_followup_price_is_bound_to_the_same_product_and_latest_read(self):
        corpus = json.loads((ROOT / "evals/answer-quality.json").read_text())
        case = next(case for case in corpus["cases"] if case["id"] == "review-followup-fresh-price")
        url = "https://gpante.com/product/audit-fixture-tree/"
        other = "https://gpante.com/product/audit-fixture-other/"
        search = {"name": "Product_Search", "arguments": {}, "result": {"ok": True, "results": [
            {"id": 9101, "url": url, "price": {"amount": "80000", "currency": "IRT"}},
            {"id": 9103, "url": other, "price": {"amount": "70000", "currency": "IRT"}}]}}
        details = {"name": "Product_Details", "arguments": {"productId": 9101}, "result": {"ok": True, "results": [
            {"id": 9101, "url": url, "price": {"amount": "90000", "currency": "IRT"}}]}}
        for answer, failure in [
                (f"[طرح درخت]({url}) ۹۰ هزار تومان است.", None),
                (f"قیمت فعلی این محصول: ۹۰ هزار تومان.\n\n[مشاهدهٔ محصول]({url})", None),
                (f"[طرح درخت]({url}) ۷۰٬۰۰۰ تومان است.", "unretrieved_product_price"),
                (f"[طرح درخت]({url}) ۸۰٬۰۰۰ تومان است.", "unretrieved_product_price"),
                (f"[طرح درخت]({url}) ۹۰ هزار ریال است.", "unretrieved_product_price"),
                (f"[طرح دیگری]({other}) ۹۰ هزار تومان است.", "missing_evidence_citation:9101"),
                (f"[طرح درخت]({url})\n\n[طرح دیگری]({other}) ۹۰ هزار تومان است.", "unbound_product_price"),
                (f"[طرح دیگری]({other}) ۹۰ هزار تومان است.\n\n[طرح درخت]({url})", "unbound_product_price"),
                (f"[طرح درخت]({url}) و [طرح دیگری]({other}) ۹۰ هزار تومان است.", "unbound_product_price"),
                (f"[طرح درخت]({url})", "missing_price")]:
            with self.subTest(failure=failure, answer=answer):
                result = quality.evaluate_case(case, self.sample(answer=answer, toolCalls=[search, details]))
                if failure:
                    self.assertIn(failure, result["failures"])
                else:
                    self.assertEqual(result["failures"], [])

    def test_zero_model_calls_is_valid_for_a_deterministic_faq(self):
        self.assertEqual(quality.evaluate_case(self.case(), self.sample(modelCalls=0))["failures"], [])

    def test_human_grade_is_separate_from_correct_citation(self):
        cases = json.loads((ROOT / "evals/answer-quality.json").read_text())["cases"]
        case = next(case for case in cases if case["id"] == "review-faq-license-no-transfer")
        corpus = {"schemaVersion": 1, "cases": [case]}
        source = "https://gpante.com/faq-ai/"
        wrong = self.sample(id=case["id"], answer=f"می‌توانید فایل را به دیگران بدهید. {source}",
                            toolCalls=[{"name": "Knowledge_Search", "arguments": {"source": "faq"},
                                "result": {"ok": True, "source": "faq", "results": [{
                                    "id": "elementor-2d8092a0", "url": source,
                                    "excerpt": "واگذاری فایل به دیگران مجاز نیست."}]}}],
                            humanReview={"license-polarity": False, "scope": True})
        result = quality.evaluate_samples(corpus, [wrong])
        self.assertEqual(result["passed"], 1)
        self.assertEqual(result["humanReview"], {"passed": 0, "failed": 1, "pending": 0})
        self.assertEqual(result["cases"][0]["humanReview"]["failedChecks"], ["license-polarity"])
        unreviewed = {key: value for key, value in wrong.items() if key != "humanReview"}
        self.assertEqual(quality.evaluate_samples(corpus, [unreviewed])["humanReview"]["pending"], 1)
        with self.assertRaises(ValueError):
            quality.evaluate_samples(corpus, [dict(wrong, humanReview={"license-polarity": "false", "scope": True})])
        item = wrong["toolCalls"][0]["result"]["results"][0]
        item["id"] = "elementor-other"
        self.assertIn("missing_evidence_citation:elementor-2d8092a0", quality.evaluate_case(case, wrong)["failures"])

    def test_cli_review_gate_distinguishes_unreviewed_failed_and_reviewed_samples(self):
        case = dict(self.case(), reviewChecks={"source-meaning": "معنای منبع حفظ شده است."})
        corpus = {"schemaVersion": 1, "cases": [case]}
        with tempfile.TemporaryDirectory() as directory:
            corpus_path = pathlib.Path(directory) / "corpus.json"
            samples_path = pathlib.Path(directory) / "samples.json"
            corpus_path.write_text(json.dumps(corpus))
            command = [sys.executable, str(ROOT / "scripts/evaluate-answer-quality.py"),
                       "--corpus", str(corpus_path), "--samples", str(samples_path)]
            for record, exit_code in [(self.sample(), 1),
                                      (self.sample(humanReview={"source-meaning": False}), 1),
                                      (self.sample(humanReview={"source-meaning": True}), 0)]:
                samples_path.write_text(json.dumps([record]))
                ordinary = subprocess.run(command, capture_output=True, text=True)
                reviewed = subprocess.run(command + ["--require-human-review"], capture_output=True, text=True)
                self.assertEqual(ordinary.returncode, 0, ordinary.stderr)
                self.assertEqual(reviewed.returncode, exit_code, reviewed.stderr)
                self.assertEqual(ordinary.stdout, reviewed.stdout)

    def test_constraints_and_explicit_versions_cannot_be_dropped(self):
        case = self.case(toolsAll=["Product_Search"], sourcesAll=[], needsCitation=False,
                         mustIncludeAny=[], arguments=[{"tool": "Product_Search", "fields": {"format": "dxf", "thickness": "2.7", "material": "mdf"}}])
        sample = self.sample(answer="اطلاعات محصول", toolCalls=[{"name": "Product_Search", "arguments": {"format": "DXF", "thickness": "۲٫۷", "material": "MDF"}, "result": {"ok": True, "results": [{"id": 1}]}}])
        self.assertEqual(quality.evaluate_case(case, sample)["failures"], [])
        del sample["toolCalls"][0]["arguments"]["thickness"]
        self.assertIn("arguments:Product_Search", quality.evaluate_case(case, sample)["failures"])

    def test_default_sources_match_the_runtime_and_explicit_mismatches_fail(self):
        for tool, source, arguments in [("Category_Search", "products", {"parentId": 0}),
                                         ("Knowledge_Search", "articles", {"search": "کورل"})]:
            with self.subTest(tool=tool):
                case = self.case(toolsAll=[tool], sourcesAll=[source], mustIncludeAny=[])
                sample = self.sample(answer="https://gpante.com/public/", toolCalls=[{
                    "name": tool, "arguments": arguments,
                    "result": {"ok": True, "source": source, "results": [{"url": "https://gpante.com/public/"}]}}])
                self.assertEqual(quality.evaluate_case(case, sample)["failures"], [])
                sample["toolCalls"][0]["arguments"]["source"] = "faq"
                self.assertIn("source_mismatch", quality.evaluate_case(case, sample)["failures"])

    def test_later_search_cannot_drop_constraints_even_after_a_valid_empty_search(self):
        corpus = json.loads((ROOT / "evals/answer-quality.json").read_text())
        case = next(case for case in corpus["cases"] if case["id"] == "product-and")
        fields = {"format": "DXF", "material": "MDF", "thickness": "۲٫۷"}
        for key in fields:
            with self.subTest(dropped=key):
                relaxed = dict(fields)
                del relaxed[key]
                sample = self.sample(answer="https://gpante.com/product/box/", toolCalls=[
                    {"name": "Product_Search", "arguments": fields, "result": {"ok": True, "results": []}},
                    {"name": "Product_Search", "arguments": relaxed, "result": {"ok": True, "results": [{"url": "https://gpante.com/product/box/"}]}}])
                self.assertIn("constraints:Product_Search", quality.evaluate_case(case, sample)["failures"])

    def test_pagination_and_sort_are_step_specific_while_filters_persist(self):
        case = self.case(toolsAll=["Product_Search"], sourcesAll=[], needsCitation=False,
                         mustIncludeAny=[], arguments=[{"tool": "Product_Search", "fields": {
                             "page": 2, "sort": "price_asc", "format": "dxf", "material": "mdf"}}])
        calls = [{"name": "Product_Search", "arguments": {"page": page, "sort": sort,
                  "format": "DXF", "material": "MDF"}, "result": {"ok": True, "results": [{"id": page}]}}
                 for page, sort in [(2, "price_asc"), (3, "relevance")]]
        self.assertEqual(quality.evaluate_case(case, self.sample(answer="اطلاعات محصول", toolCalls=calls))["failures"], [])

    def test_details_evidence_cannot_replace_constrained_discovery_with_an_unmatched_product(self):
        case = self.case(toolsAll=["Product_Search"], sourcesAll=[], mustIncludeAny=[],
                         arguments=[{"tool": "Product_Search", "fields": {"format": "dxf", "material": "mdf"}}])
        search = {"name": "Product_Search", "arguments": {"format": "DXF", "material": "MDF"},
                  "result": {"ok": True, "results": [{"id": 1, "url": "https://gpante.com/product/matching/"}]}}
        for product_id, slug in [(1, "matching"), (2, "unmatched")]:
            details = {"name": "Product_Details", "arguments": {"productId": product_id},
                       "result": {"ok": True, "results": [{"id": product_id, "url": f"https://gpante.com/product/{slug}/"}]}}
            failures = quality.evaluate_case(case, self.sample(answer=f"https://gpante.com/product/{slug}/", toolCalls=[search, details]))["failures"]
            self.assertEqual("constraints:Product_Details" in failures, product_id == 2)

    def test_site_product_evidence_cannot_bypass_constrained_discovery(self):
        case = self.case(toolsAll=["Product_Search"], sourcesAll=[], mustIncludeAny=[],
                         arguments=[{"tool": "Product_Search", "fields": {"format": "dxf", "material": "mdf"}}])
        search = {"name": "Product_Search", "arguments": {"format": "DXF", "material": "MDF"},
                  "result": {"ok": True, "results": [{"id": 1, "url": "https://gpante.com/product/matching/"}]}}
        for product_id, slug in [(1, "matching"), (2, "unmatched")]:
            site = {"name": "Knowledge_Search", "arguments": {"source": "site", "search": "باکس"},
                    "result": {"ok": True, "source": "site", "results": [
                        {"kind": "product", "id": product_id, "url": f"https://gpante.com/product/{slug}/"}]}}
            failures = quality.evaluate_case(case, self.sample(answer=f"https://gpante.com/product/{slug}/", toolCalls=[search, site]))["failures"]
            self.assertEqual("constraints:Knowledge_Search" in failures, product_id == 2)

    def test_no_tools_for_greeting_and_limits_are_checked(self):
        case = self.case(toolsAll=[], sourcesAll=[], needsEvidence=False, needsCitation=False, mustIncludeAny=[], noTools=True)
        self.assertEqual(quality.evaluate_case(case, self.sample(answer="سلام", toolCalls=[], modelCalls=1))["failures"], [])
        failures = quality.evaluate_case(case, self.sample(toolCalls=self.sample()["toolCalls"] * 4, modelCalls=5))["failures"]
        self.assertIn("unexpected_tool", failures)
        self.assertIn("tool_limit", failures)
        self.assertIn("model_limit", failures)

    def test_forbidden_claim_and_missing_required_meaning_fail(self):
        failures = quality.evaluate_case(self.case(), self.sample(answer="حساب اجباری است."))["failures"]
        self.assertIn("forbidden_fragment", failures)
        self.assertIn("missing_answer_fragment", failures)

    def test_duplicate_samples_and_missing_cases_cannot_inflate_score(self):
        corpus = {"schemaVersion": 1, "cases": [self.case()]}
        with self.assertRaises(ValueError):
            quality.evaluate_samples(corpus, [self.sample(), self.sample()])
        result = quality.evaluate_samples(corpus, [])
        self.assertEqual(result["passed"], 0)
        self.assertEqual(result["cases"][0]["failures"], ["missing_sample"])

    def test_retrieval_scores_empty_results_and_source_errors_separately(self):
        cases = [{"id": str(i), "retrieval": {"query": str(i), "expectedAnyTitles": ["ایمیل"]}} for i in range(3)]
        def reader(query):
            if query == "2":
                raise ValueError("unavailable")
            return [{"title": {"rendered": "اگر ایمیل ندارم؟"}}] if query == "0" else []
        result = quality.evaluate_retrieval({"cases": cases}, reader)
        self.assertEqual((result["passed"], result["misses"], result["errors"]), (1, 1, 1))

    def test_live_mode_rejects_arbitrary_destinations(self):
        for url in ["http://gpante.com/wp-json/gpante-support/v1/knowledge", "https://evil.example/", "https://gpante.com/wp-admin/"]:
            with self.assertRaises(ValueError):
                quality.public_reader(url)

    def test_default_cli_is_offline_validation(self):
        result = subprocess.run([sys.executable, str(ROOT / "scripts/evaluate-answer-quality.py")], capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout)["mode"], "corpus_validation")


if __name__ == "__main__":
    unittest.main()
