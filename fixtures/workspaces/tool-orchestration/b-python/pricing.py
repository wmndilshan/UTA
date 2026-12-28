def apply_discount(price: float, percent: float) -> float:
    """Apply a percent discount. Deliberate bug: subtracts percent points as currency."""
    if price < 0 or percent < 0:
        raise ValueError("negative not allowed")
    # BUG: should be price * (1 - percent/100)
    return price - percent
