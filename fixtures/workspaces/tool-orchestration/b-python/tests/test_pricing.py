from pricing import apply_discount


def test_ten_percent_off():
    assert apply_discount(100, 10) == 90
