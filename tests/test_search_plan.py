import sqlite3
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from fju_outline.ai_usage import UsageLedger
from fju_outline.search_plan import SearchPlanError, SearchPlanService, search_filter_options
from fju_outline.web import create_app
from fju_outline import web


def options():
    return search_filter_options({
        "credits": [{"value": "2", "label": "2 學分"}, {"value": "3", "label": "3 學分"}],
        "teaching_languages": [{"value": "全英文", "label": "全英文"}],
        "divisions": [{"value": name, "label": name} for name in ("日間部", "進修部", "研究所")],
    })


def test_credit_options_use_the_same_numeric_values_as_browser_filters():
    result = search_filter_options({"credits": [{"value": "3.0", "label": "3 學分"}, {"value": "0.5", "label": "0.5 學分"}]})
    assert [item["value"] for item in result["creditFilters"]] == ["3", "0.5"]


class Responses:
    def __init__(self, plan):
        self.plan = plan
        self.calls = []

    def parse(self, **kwargs):
        self.calls.append(kwargs)
        return SimpleNamespace(output_parsed=self.plan, usage=None)


def service(plan):
    client = SimpleNamespace(responses=Responses(plan))
    return SearchPlanService(options(), client=client, model="test-parser"), client


def condition(field="weekdays", values=None, source="星期五", operator="include"):
    return {"field": field, "operator": operator, "values": values or ["5"], "source": source}


@pytest.mark.parametrize("source", ["最好不要早八", "不要早八"])
def test_soft_exclusion_never_removes_courses_even_if_returned_as_required(source):
    parser, _ = service({"semanticQuery": "兒童發展", "filters": [
        condition("sections", ["D1"], source, "exclude"),
        condition("weekdays", ["5"], "星期五一定不能排", "exclude"),
    ], "unsupported": []})
    result = parser.parse("兒童發展，最好不要早八，但星期五一定不能排")
    assert [item["field"] for item in result["filters"]] == ["weekdays"]
    assert "偏好" in result["unsupported"][0]


def test_plan_keeps_original_input_and_sends_no_course_corpus():
    parser, client = service({"semanticQuery": "NLP", "filters": [condition()], "unsupported": []})
    result = parser.parse("星期五的 NLP 課")
    assert result["semanticQuery"] == "NLP"
    assert result["filters"][0]["values"] == ["5"]
    call = client.responses.calls[0]
    assert call["input"][1]["content"] == "星期五的 NLP 課"
    assert call["store"] is False
    assert result["version"] == "llm-search-plan-v1"
    assert result["options"]["teachingLanguages"] == [{"value": "全英文", "label": "全英文"}]


@pytest.mark.parametrize("filters", [
    [condition(values=["8"])],
    [condition(source="星期三")],
    [condition(), condition()],
    [condition(field="invented")],
    [condition(field="assessmentStyle", values=["no_exams"], operator="exclude")],
])
def test_invalid_model_filters_are_rejected_without_leaking_response(filters):
    parser, _ = service({"semanticQuery": "NLP", "filters": filters, "unsupported": []})
    with pytest.raises(SearchPlanError) as error:
        parser.parse("星期五 NLP")
    assert error.value.status_code == 502
    assert "NLP" not in error.value.message


def test_contradictory_conditions_do_not_fall_back_to_unfiltered_search():
    parser, _ = service({"semanticQuery": "NLP", "filters": [condition(), condition(operator="exclude")], "unsupported": []})
    with pytest.raises(SearchPlanError) as error:
        parser.parse("星期五不要星期五的 NLP")
    assert error.value.status_code == 422


def test_filter_only_and_negated_time_are_preserved():
    parser, _ = service({"semanticQuery": "", "filters": [condition(field="sections", values=["D1"], operator="exclude", source="不要早八")], "unsupported": []})
    result = parser.parse("不要早八")
    assert result["semanticQuery"] == ""
    assert result["filters"][0]["field"] == "sections"


@pytest.mark.parametrize(("source", "field", "values"), [
    ("只看本系", "departmentScope", ["home"]),
    ("只看外系", "departmentScope", ["external"]),
    ("外系也可以", "departmentScope", ["home", "external"]),
    ("只要通識", "departmentScope", ["general"]),
    ("本系和通識", "departmentScope", ["home", "general"]),
    ("不限科系連通識也要", "departmentScope", ["home", "external", "general"]),
    ("不要比我年級高的課", "gradeScope", ["not_higher"]),
    ("高年級也可", "gradeScope", ["all"]),
    ("只看同部別", "divisionScope", ["same"]),
    ("也看進修部", "divisionScope", ["all"]),
    ("只看進修部", "divisions", ["進修部"]),
    ("只看同學制", "studyLevelScope", ["same"]),
    ("研究所也可以", "studyLevelScope", ["all"]),
    ("不要研究所", "studyLevelScope", ["undergraduate"]),
    ("只要碩班", "studyLevelScope", ["master"]),
    ("只看研究所", "studyLevelScope", ["master", "doctoral"]),
    ("不要碩士班", "studyLevelScope", ["undergraduate", "doctoral"]),
])
def test_valid_scope_filters_are_preserved_without_inventing_other_restrictions(source, field, values):
    filters = [condition(field, values, source)]
    parser, _ = service({"semanticQuery": "", "filters": filters, "unsupported": []})
    assert parser.parse(source)["filters"] == filters


def test_scope_choices_compose_with_independent_filters_and_corrections():
    text = "只看本系，改成只看外系，年級不限，不要進修部，限兩學分，最好不要早八"
    filters = [
        condition("departmentScope", ["external"], "改成只看外系"),
        condition("gradeScope", ["all"], "年級不限"),
        condition("divisions", ["進修部"], "不要進修部", "exclude"),
        condition("creditFilters", ["2"], "限兩學分"),
    ]
    parser, client = service({"semanticQuery": "", "filters": filters, "unsupported": ["最好不要早八是偏好，未套用。"]})
    result = parser.parse(text)
    assert result["filters"] == filters
    assert result["unsupported"] == ["最好不要早八是偏好，未套用。"]
    assert len(client.responses.calls) == 1


@pytest.mark.parametrize("filters", [
    [condition("departmentScope", ["external"], "外系", "exclude")],
    [condition("departmentScope", ["all"], "外系")],
    [condition("gradeScope", ["all", "not_higher"], "不限年級")],
    [condition("studyLevelScope", ["master", "all"], "碩士")],
    [condition("divisionScope", ["same", "all"], "進修部")],
    [condition("divisionScope", ["all"], "進修部"), condition("divisions", ["進修部"], "進修部")],
])
def test_invalid_scope_combinations_are_rejected(filters):
    parser, _ = service({"semanticQuery": "", "filters": filters, "unsupported": []})
    with pytest.raises(SearchPlanError) as error:
        parser.parse("外系，進修部，碩士，不限年級")
    assert error.value.status_code == 502


def test_unsupported_preferences_remain_visible():
    parser, _ = service({"semanticQuery": "Python", "filters": [], "unsupported": ["最好星期五是偏好，尚未套用。"]})
    assert parser.parse("Python 最好星期五")["unsupported"]


def test_preference_alone_does_not_run_an_unfiltered_search():
    parser, _ = service({"semanticQuery": "", "filters": [], "unsupported": ["最好不要早八是偏好。"]})
    with pytest.raises(SearchPlanError, match="只有偏好") as error:
        parser.parse("最好不要早八")
    assert error.value.status_code == 422


@pytest.mark.parametrize("environment, inspect", [(None, False), ("production", False), ("development", True)])
def test_inspection_only_extends_the_single_development_call(monkeypatch, environment, inspect):
    if environment is None:
        monkeypatch.delenv("FJU_ENV", raising=False)
    else:
        monkeypatch.setenv("FJU_ENV", environment)
    evidence = {"topicSources": ["人工智慧"], "preferenceSources": ["最好不要考試,但有也沒關係"]}
    base = {"semanticQuery": "人工智慧", "filters": [condition(operator="exclude", source="星期五不行")],
            "unsupported": ["偏好未套用"]}
    responses = Responses({**base, **evidence} if inspect else base)
    monkeypatch.setattr(web, "_build_ai_client", lambda: SimpleNamespace(responses=responses))
    monkeypatch.setattr(web, "_build_ai_usage_ledger", lambda: None)
    parser = web._build_search_plan_service({})
    result = parser.parse("想學人工智慧，星期五不行，最好不要考試，但有也沒關係")
    assert len(responses.calls) == 1
    call = responses.calls[0]
    assert ("preferenceSources" in call["input"][0]["content"]) == inspect
    for key, value in evidence.items():
        assert (key in call["text_format"].model_fields) == inspect
        assert result.get(key) == (value if inspect else None)
    for key, value in base.items():
        assert result[key] == value


def test_refusal_and_provider_errors_are_sanitized():
    parser, client = service(None)
    with pytest.raises(SearchPlanError, match="無法可靠判讀"):
        parser.parse("Python")
    def fail(**kwargs):
        raise RuntimeError("secret-provider-response")
    client.responses.parse = fail
    with pytest.raises(SearchPlanError) as error:
        parser.parse("Python")
    assert "secret-provider-response" not in error.value.message


def test_monthly_limit_prevents_another_provider_call(tmp_path):
    parser, client = service({"semanticQuery": "Python", "filters": [], "unsupported": []})
    parser.ledger = UsageLedger(tmp_path / "usage.sqlite3", monthly_limit=1)
    parser.parse("Python")
    with pytest.raises(SearchPlanError) as error:
        parser.parse("Python")
    assert error.value.status_code == 429
    assert len(client.responses.calls) == 1


def test_blank_input_is_free_and_failed_plans_use_one_reservation(tmp_path):
    parser, client = service(None)
    db = tmp_path / "usage.sqlite3"
    parser.ledger = UsageLedger(db, monthly_limit=1)
    with pytest.raises(SearchPlanError) as blank:
        parser.parse(" \u200b\t")
    assert blank.value.status_code == 422
    assert not client.responses.calls

    with pytest.raises(SearchPlanError) as failed:
        parser.parse("資料科學")
    assert failed.value.status_code == 502
    with pytest.raises(SearchPlanError) as exhausted:
        parser.parse("資料科學")
    assert exhausted.value.status_code == 429
    assert len(client.responses.calls) == 1
    with sqlite3.connect(db) as connection:
        assert connection.execute(
            "SELECT calls, completed, failed, input_tokens, output_tokens FROM ai_usage"
        ).fetchall() == [(1, 0, 1, 0, 0)]


def test_endpoint_validation_unconfigured_service_and_rate_limit(monkeypatch):
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    with TestClient(create_app(load_runtime=False)) as client:
        assert client.post("/api/v1/search-plan", json={"text": "Python"}).status_code == 503
        assert client.post("/api/v1/search-plan", json={"text": "x" * 501}).status_code == 422
    monkeypatch.setenv("OPENAI_API_KEY", "test-key")
    monkeypatch.setenv("FJU_AI_REQUESTS_PER_MINUTE", "1")
    parser, _ = service({"semanticQuery": "Python", "filters": [], "unsupported": []})
    with TestClient(create_app(search_plan_service=parser, load_runtime=False)) as client:
        response = client.post("/api/v1/search-plan", json={"text": "Python"})
        assert response.status_code == 200
        assert response.headers["cache-control"] == "no-store"
        assert client.post("/api/v1/search-plan", json={"text": "Python"}).status_code == 429
