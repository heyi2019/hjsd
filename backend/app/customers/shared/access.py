from app.core.errors import RateLimited
from app.core.ratelimit import CustomerRateLimiter
from app.core.security import CurrentUser

customer_access_limiter = CustomerRateLimiter()


def limit_customer_access(user: CurrentUser, action: str, limit: int) -> None:
    if not customer_access_limiter.is_allowed(f"{action}:{user.id}", limit, 60):
        raise RateLimited("请求过于频繁，请稍后重试")
