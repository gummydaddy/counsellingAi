"""URL configuration for common app API."""

from django.urls import path, include
from rest_framework.routers import DefaultRouter
from .views import (
    ClinicalInsightViewSet,
    CounsellingSessionViewSet,
    ai_chat_proxy,
    ai_operation,
    ai_session_operation,
)

router = DefaultRouter()
router.register(r'insights', ClinicalInsightViewSet, basename='clinical-insight')
router.register(r'sessions', CounsellingSessionViewSet, basename='counselling-session')

urlpatterns = [
    path('', include(router.urls)),
    path('ai/chat/', ai_chat_proxy, name='ai-chat-proxy'),
    path('ai/operation/', ai_operation, name='ai-operation'),
    path(
        'ai/sessions/<uuid:session_id>/<str:operation>/',
        ai_session_operation,
        name='ai-session-operation',
    ),
]