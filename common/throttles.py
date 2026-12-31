"""Throttles for AI endpoints: per-user rate + subscription plan quotas."""
from __future__ import annotations

import time

from django.conf import settings
from django.core.cache import cache
from django.utils import timezone
from rest_framework.throttling import BaseThrottle, ScopedRateThrottle  # noqa: F401


def _billing_period() -> str:
    now = timezone.now()
    return f"{now.year}-{now.month:02d}"


def _resolve_plan(user):
    try:
        from organizations.models import OrganizationMembership

        membership = (
            OrganizationMembership.objects.select_related("organization")
            .filter(user=user, status="active")
            .first()
        )
        if not membership:
            return None
        subscription = getattr(membership.organization, "subscription", None)
        return getattr(subscription, "plan", None)
    except Exception:
        return None


def get_user_quota(user):
    plan = _resolve_plan(user)
    requests_limit = getattr(plan, "ai_requests_per_period", None) if plan else None
    tokens_limit = getattr(plan, "ai_tokens_per_period", None) if plan else None
    return {
        "requests_limit": requests_limit or getattr(settings, "AI_DEFAULT_REQUESTS_PER_PERIOD", 100),
        "tokens_limit": tokens_limit or getattr(settings, "AI_DEFAULT_TOKENS_PER_PERIOD", 200000),
    }


def _keys(user):
    period = _billing_period()
    uid = getattr(user, "pk", "anon")
    return (
        f"ai_quota:req:{uid}:{period}",
        f"ai_quota:tok:{uid}:{period}",
    )


def record_tokens(user, tokens: int) -> None:
    if not user or not getattr(user, "is_authenticated", False):
        return
    _, token_key = _keys(user)
    try:
        cache.add(token_key, 0)
        cache.incr(token_key, delta=max(0, int(tokens or 0)))
    except ValueError:
        cache.set(token_key, max(0, int(tokens or 0)), 5000)


def get_quota_remaining(user) -> dict:
    if not user or not getattr(user, "is_authenticated", False):
        return {}
    quota = get_user_quota(user)
    req_key, tok_key = _keys(user)
    return {
        "requests_limit": quota["requests_limit"],
        "requests_used": int(cache.get(req_key, 0) or 0),
        "tokens_limit": quota["tokens_limit"],
        "tokens_used": int(cache.get(tok_key, 0) or 0),
    }


class SubscriptionQuotaThrottle(BaseThrottle):
    """Enforce request/token quotas from the user's active SubscriptionPlan."""

    def allow_request(self, request, view):
        user = getattr(request, "user", None)
        if not user or not getattr(user, "is_authenticated", False):
            return True

        quota = get_user_quota(user)
        req_key, tok_key = _keys(user)
        requests_used = int(cache.get(req_key, 0) or 0)
        tokens_used = int(cache.get(tok_key, 0) or 0)

        if requests_used >= quota["requests_limit"]:
            self.wait_time = self._wait_seconds()
            return False
        if tokens_used >= quota["tokens_limit"]:
            self.wait_time = self._wait_seconds()
            return False

        try:
            cache.add(req_key, 0, self._wait_seconds())
            cache.incr(req_key)
        except ValueError:
            cache.set(req_key, 1, self._wait_seconds())
        return True

    def wait(self):
        return getattr(self, "wait_time", 3600)

    @staticmethod
    def _wait_seconds() -> int:
        now = timezone.now()
        if now.month == 12:
            next_month = now.replace(year=now.year + 1, month=1, day=1, hour=0, minute=0, second=0, microsecond=0)
        else:
            next_month = now.replace(month=now.month + 1, day=1, hour=0, minute=0, second=0, microsecond=0)
        return max(1, int((next_month - now).total_seconds()))
