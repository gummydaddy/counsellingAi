"""URL configuration for common app API."""

from django.urls import path, include
from rest_framework.routers import DefaultRouter
from .views import ClinicalInsightViewSet, CounsellingSessionViewSet, ai_chat_proxy, ai_analyze_proxy

router = DefaultRouter()
router.register(r'insights', ClinicalInsightViewSet, basename='clinical-insight')
router.register(r'sessions', CounsellingSessionViewSet, basename='counselling-session')

urlpatterns = [
    path('', include(router.urls)),
    path('ai/chat/', ai_chat_proxy, name='ai-chat-proxy'),
    path('ai/analyze/', ai_analyze_proxy, name='ai-analyze-proxy'),
]