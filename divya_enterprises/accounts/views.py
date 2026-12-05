from django.contrib.auth import get_user_model
from rest_framework import generics, permissions
from rest_framework.authtoken.views import ObtainAuthToken
from rest_framework.response import Response
from rest_framework.views import APIView

from .permissions import IsAdminUser
from .serializers import StaffUserSerializer, UserSerializer
from .throttling import LoginRateThrottle

User = get_user_model()


class LoginView(ObtainAuthToken):
    """POST username/password -> {"token": ...} (DRF authtoken, as before).

    Attempts are throttled per client address ("login" scope; behind
    Cloudflare the address comes from CF-Connecting-IP, see throttling.py).
    The throttle is off unless a "login" rate is configured.
    """

    throttle_classes = [LoginRateThrottle]
    throttle_scope = "login"


obtain_auth_token = LoginView.as_view()


class UserListCreateView(generics.ListCreateAPIView):
    serializer_class = UserSerializer
    permission_classes = [permissions.IsAuthenticated, IsAdminUser]
    queryset = User.objects.all().order_by("id")


class UserDetailView(generics.RetrieveUpdateDestroyAPIView):
    serializer_class = UserSerializer
    permission_classes = [permissions.IsAuthenticated, IsAdminUser]
    queryset = User.objects.all()


class StaffUserListView(generics.ListAPIView):
    serializer_class = StaffUserSerializer
    permission_classes = [permissions.IsAuthenticated]
    queryset = User.objects.filter(is_active=True).order_by("id")


class CurrentUserView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def get(self, request):
        return Response(UserSerializer(request.user).data)
