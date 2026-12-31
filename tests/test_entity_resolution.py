from app.entity_resolution import names_look_similar, normalize_company_name, person_key


def test_normalize_strips_company_suffixes():
    assert normalize_company_name("Northwind Analytics Ltd.") == "northwind analytics"
    assert normalize_company_name("NORTHWIND ANALYTICS LIMITED") == "northwind analytics"


def test_similar_names_and_person_keys():
    assert names_look_similar("NORTHWIND ANALYTICS LTD", "NORTHWIND ANALYTICS HOLDINGS LTD")
    assert not names_look_similar("NORTHWIND ANALYTICS LTD", "UNRELATED SHIPPING LTD")
    assert person_key("DOE, Jane") == "person:doe-jane"
